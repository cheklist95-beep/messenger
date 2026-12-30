import http from 'node:http';
import crypto from 'node:crypto';
import argon2 from 'argon2';
import pg from 'pg';

const { Pool } = pg;
const port = Number(process.env.PORT || 8090);
const production = process.env.NODE_ENV === 'production';
const allowedOrigins = new Set(String(process.env.CORS_ORIGINS || (production ? '' : 'http://localhost:3000,http://localhost:5173,http://127.0.0.1:3000,http://127.0.0.1:5173')).split(',').map(value => value.trim()).filter(Boolean));
if (production && allowedOrigins.size === 0) throw new Error('CORS_ORIGINS must list the trusted web app origins in production');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined });
const attempts = new Map();
const normalizePhone = value => String(value || '').replace(/[\s()-]/g, '');
const validPhone = value => /^\+[1-9]\d{7,14}$/.test(value);
const sendJson = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
async function body(req) { let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 8192) throw new Error('Request too large'); } return raw ? JSON.parse(raw) : {}; }
function limited(key, max, windowMs) { const now = Date.now(); const old = (attempts.get(key) || []).filter(t => now - t < windowMs); if (old.length >= max) return false; old.push(now); attempts.set(key, old); return true; }
async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS snichat_identity (phone text PRIMARY KEY, password_hash text NOT NULL, nickname text NOT NULL, matrix_user text UNIQUE, created_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query('ALTER TABLE snichat_identity ADD COLUMN IF NOT EXISTS matrix_user text');
  await pool.query('ALTER TABLE snichat_identity ADD COLUMN IF NOT EXISTS sms_notifications_enabled boolean NOT NULL DEFAULT false');
  await pool.query(`CREATE TABLE IF NOT EXISTS snichat_sessions (token_hash text PRIMARY KEY, phone text NOT NULL REFERENCES snichat_identity(phone) ON DELETE CASCADE, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
}
async function provisionMatrix(phone, password) {
  const base = String(process.env.MATRIX_BASE_URL || '').replace(/\/$/, '');
  const sharedSecret = process.env.MATRIX_REGISTRATION_SHARED_SECRET || '';
  const serverName = process.env.MATRIX_SERVER_NAME || '';
  if (!base || !sharedSecret || !serverName) return null;
  const username = 'u' + crypto.createHmac('sha256', sharedSecret).update('snichat-matrix-user:' + phone).digest('hex').slice(0, 24);
  const matrixPassword = crypto.createHmac('sha256', sharedSecret).update('snichat-matrix-password:' + phone + ':' + password).digest('hex');
  const nonceResponse = await fetch(base + '/_synapse/admin/v1/register', { signal: AbortSignal.timeout(10000) });
  if (!nonceResponse.ok) throw new Error('Matrix registration endpoint is unavailable');
  const nonceData = await nonceResponse.json();
  const mac = crypto.createHmac('sha1', sharedSecret).update(nonceData.nonce + '\0' + username + '\0' + matrixPassword + '\0' + 'notadmin').digest('hex');
  const registration = await fetch(base + '/_synapse/admin/v1/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nonce: nonceData.nonce, username, password: matrixPassword, admin: false, mac }),
    signal: AbortSignal.timeout(10000)
  });
  if (!registration.ok) {
    const failure = await registration.json().catch(() => ({}));
    if (failure.errcode !== 'M_USER_IN_USE') throw new Error('Matrix account provisioning failed: ' + (failure.errcode || registration.status));
  }
  const login = await fetch(base + '/_matrix/client/v3/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'm.login.password', identifier: { type: 'm.id.user', user: username }, password: matrixPassword, initial_device_display_name: 'Snichat' }),
    signal: AbortSignal.timeout(10000)
  });
  const session = await login.json().catch(() => ({}));
  if (!login.ok || !session.access_token) throw new Error('Matrix login failed: ' + (session.errcode || login.status));
  await pool.query('UPDATE snichat_identity SET matrix_user=$2 WHERE phone=$1', [phone, '@' + username + ':' + serverName]);
  const clientBaseRaw = String(process.env.MATRIX_PUBLIC_BASE_URL || base);
  const clientBase = clientBaseRaw.endsWith('/') ? clientBaseRaw.slice(0, -1) : clientBaseRaw;
  return { userId: session.user_id, accessToken: session.access_token, deviceId: session.device_id, homeserver: clientBase };
}
async function sendNewMessageSms(phone) {
  const apiId = String(process.env.SMS_RU_API_ID || '');
  if (!apiId) return { sent: false, reason: 'provider_not_configured' };
  const form = new URLSearchParams({
    api_id: apiId,
    to: phone.replace(/^\\+/, ''),
    msg: 'У тебя новое сообщение в Snichat. Открой приложение.',
    json: '1',
    ...(process.env.SMS_RU_TEST === 'false' ? {} : { test: '1' })
  });
  const response = await fetch('https://sms.ru/sms/send', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) return { sent: false, reason: 'provider_http_error' };
  const result = await response.json().catch(() => null);
  const numberResult = result?.sms?.[phone.replace(/^\\+/, '')];
  if (result?.status_code !== 100 || numberResult?.status_code !== 100) {
    return { sent: false, reason: 'provider_rejected', providerCode: numberResult?.status_code ?? result?.status_code ?? null };
  }
  return { sent: true, testMode: process.env.SMS_RU_TEST !== 'false', smsId: numberResult.sms_id ?? null };
}
async function route(req, res) {
  const origin = String(req.headers.origin || '');
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-credentials', 'true');
    res.setHeader('vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    if (!origin || !allowedOrigins.has(origin)) return sendJson(res, 403, { error: 'origin_not_allowed' });
    res.writeHead(204, {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'Authorization, Content-Type',
      'access-control-max-age': '600',
      'vary': 'Origin'
    });
    return res.end();
  }
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true, service: 'snichat-identity', mode: production ? 'production' : 'development', matrixProvisioningConfigured: Boolean(process.env.MATRIX_BASE_URL && process.env.MATRIX_REGISTRATION_SHARED_SECRET && process.env.MATRIX_SERVER_NAME), smsConfigured: Boolean(process.env.SMS_RU_API_ID), smsTestMode: process.env.SMS_RU_TEST !== 'false' });
  if (req.method === 'GET' && url.pathname === '/v1/settings') {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) return sendJson(res, 401, { error: 'unauthorized' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const result = await pool.query(
      'SELECT i.sms_notifications_enabled FROM snichat_sessions s JOIN snichat_identity i ON i.phone=s.phone WHERE s.token_hash=$1 AND s.expires_at>now()',
      [tokenHash]
    );
    if (!result.rowCount) return sendJson(res, 401, { error: 'session_expired' });
    return sendJson(res, 200, { ok: true, smsNotificationsEnabled: result.rows[0].sms_notifications_enabled });
  }
  if (req.method !== 'POST') return sendJson(res, 404, { error: 'not_found' });
  const data = await body(req);
  if (url.pathname === '/internal/notifications/new-message') {
    const supplied = String(req.headers.authorization || '').replace(/^Bearer\\s+/i, '');
    const expected = String(process.env.INTERNAL_NOTIFICATION_TOKEN || '');
    const suppliedBytes = Buffer.from(supplied);
    const expectedBytes = Buffer.from(expected);
    if (!expected || suppliedBytes.length !== expectedBytes.length || !crypto.timingSafeEqual(suppliedBytes, expectedBytes)) {
      return sendJson(res, 401, { error: 'unauthorized' });
    }
    const recipientPhone = normalizePhone(data.phone);
    if (!validPhone(recipientPhone)) return sendJson(res, 400, { error: 'invalid_phone' });
    const recipient = await pool.query('SELECT sms_notifications_enabled FROM snichat_identity WHERE phone=$1', [recipientPhone]);
    if (!recipient.rowCount || !recipient.rows[0].sms_notifications_enabled) {
      return sendJson(res, 200, { ok: true, skipped: 'notifications_disabled_or_user_missing' });
    }
    if (!limited('sms-notification:' + recipientPhone, 3, 60 * 60 * 1000)) {
      return sendJson(res, 429, { error: 'sms_rate_limited' });
    }
    const result = await sendNewMessageSms(recipientPhone);
    return sendJson(res, result.sent ? 200 : 503, { ok: result.sent, ...result });
  }
  
  const phone = normalizePhone(data.phone);
  if (['/v1/register', '/v1/login'].includes(url.pathname) && !validPhone(phone)) return sendJson(res, 400, { error: 'invalid_phone', hint: 'Use international format, for example +79991234567.' });
  const ip = req.socket.remoteAddress || 'unknown';
  if (url.pathname === '/v1/login') {
    if (!limited('login:' + phone + ':' + ip, 8, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'rate_limited' });
    const password = String(data.password || '');
    const account = await pool.query('SELECT password_hash, nickname FROM snichat_identity WHERE phone=$1', [phone]);
    if (!account.rowCount || password.length > 128 || !await argon2.verify(account.rows[0].password_hash, password).catch(() => false)) return sendJson(res, 401, { error: 'invalid_credentials' });
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    await pool.query('INSERT INTO snichat_sessions(token_hash,phone,expires_at) VALUES($1,$2,now()+interval \'30 days\')', [tokenHash, phone]);
    let matrix = null;
    try { matrix = await provisionMatrix(phone, password); }
    catch (error) { console.error('Matrix provisioning/login pending:', error.message); }
    return sendJson(res, 200, { ok: true, token, matrixProvisioning: matrix ? 'ready' : 'pending_configuration_or_retry', matrix, user: { phone, nickname: account.rows[0].nickname } });
  }
  if (url.pathname === '/v1/settings/sms-notifications') {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) return sendJson(res, 401, { error: 'unauthorized' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = await pool.query('SELECT phone FROM snichat_sessions WHERE token_hash=$1 AND expires_at>now()', [tokenHash]);
    if (!session.rowCount) return sendJson(res, 401, { error: 'session_expired' });
    if (typeof data.enabled !== 'boolean') return sendJson(res, 400, { error: 'enabled_must_be_boolean' });
    await pool.query('UPDATE snichat_identity SET sms_notifications_enabled=$2 WHERE phone=$1', [session.rows[0].phone, data.enabled]);
    return sendJson(res, 200, { ok: true, enabled: data.enabled });
  }
  
  if (url.pathname === '/v1/users/lookup') {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) return sendJson(res, 401, { error: 'unauthorized' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = await pool.query('SELECT phone FROM snichat_sessions WHERE token_hash=$1 AND expires_at>now()', [tokenHash]);
    if (!session.rowCount) return sendJson(res, 401, { error: 'session_expired' });
    if (!limited('lookup:' + session.rows[0].phone, 30, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'rate_limited' });
    const targetPhone = normalizePhone(data.phone);
    if (!validPhone(targetPhone)) return sendJson(res, 400, { error: 'invalid_phone' });
    if (targetPhone === session.rows[0].phone) return sendJson(res, 400, { error: 'cannot_add_self' });
    const target = await pool.query('SELECT nickname, matrix_user FROM snichat_identity WHERE phone=$1', [targetPhone]);
    if (!target.rowCount || !target.rows[0].matrix_user) return sendJson(res, 404, { error: 'user_not_found' });
    return sendJson(res, 200, { ok: true, user: { nickname: target.rows[0].nickname, matrixUserId: target.rows[0].matrix_user } });
  }
  if (url.pathname === '/v1/me') {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token) return sendJson(res, 401, { error: 'unauthorized' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const account = await pool.query('SELECT i.phone, i.nickname FROM snichat_sessions s JOIN snichat_identity i ON i.phone=s.phone WHERE s.token_hash=$1 AND s.expires_at>now()', [tokenHash]);
    if (!account.rowCount) return sendJson(res, 401, { error: 'session_expired' });
    return sendJson(res, 200, { ok: true, user: account.rows[0] });
  }
  if (url.pathname === '/v1/logout') {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (token) await pool.query('DELETE FROM snichat_sessions WHERE token_hash=$1', [crypto.createHash('sha256').update(token).digest('hex')]);
    return sendJson(res, 200, { ok: true });
  }
  if (url.pathname === '/v1/register') {
    if (!limited('register:' + phone + ':' + ip, 5, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'rate_limited' });
    const password = String(data.password || '');
    const nickname = String(data.nickname || '').trim();
    if (password.length < 10 || password.length > 128) return sendJson(res, 400, { error: 'password_length', hint: 'Password must be 10–128 characters.' });
    if (nickname.length < 2 || nickname.length > 32) return sendJson(res, 400, { error: 'invalid_nickname' });
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    try { await pool.query('INSERT INTO snichat_identity(phone,password_hash,nickname) VALUES($1,$2,$3)', [phone, passwordHash, nickname]); }
    catch (error) { if (error.code === '23505') return sendJson(res, 409, { error: 'account_exists' }); throw error; }
    let matrixProvisioning = 'pending_configuration';
    try { const matrix = await provisionMatrix(phone, password); matrixProvisioning = matrix ? 'ready' : 'pending_configuration'; }
    catch (error) { console.error('Matrix account provisioning pending:', error.message); matrixProvisioning = 'retry_on_login'; }
    return sendJson(res, 201, { ok: true, accountCreated: true, matrixProvisioning });
  }
  return sendJson(res, 404, { error: 'not_found' });
}
const server = http.createServer((req, res) => { route(req, res).catch(error => { console.error('identity request failed:', error.message); if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' }); else res.end(); }); });
await init();
server.listen(port, '0.0.0.0', () => console.log(`Snichat identity listening on ${port}`));
