import http from 'node:http';
import crypto from 'node:crypto';
import argon2 from 'argon2';
import pg from 'pg';

const { Pool } = pg;
const port = Number(process.env.PORT || 8090);
const production = process.env.NODE_ENV === 'production';
const devOtp = process.env.OTP_DEV_MODE === 'true';
const allowedOrigins = new Set(String(process.env.CORS_ORIGINS || (production ? '' : 'http://localhost:3000,http://localhost:5173,http://127.0.0.1:3000,http://127.0.0.1:5173')).split(',').map(value => value.trim()).filter(Boolean));
if (production && allowedOrigins.size === 0) throw new Error('CORS_ORIGINS must list the trusted web app origins in production');
if (production && devOtp) throw new Error('OTP_DEV_MODE must be disabled in production');
if (production && (!process.env.OTP_PEPPER || process.env.OTP_PEPPER.length < 32)) throw new Error('OTP_PEPPER must be a random secret of at least 32 characters in production');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined });
const ttl = Math.max(60, Math.min(600, Number(process.env.OTP_TTL_SECONDS || 300)));
const attempts = new Map();
const otpHash = (phone, code) => crypto.createHmac('sha256', process.env.OTP_PEPPER || 'local-development-only').update(phone + ':' + code).digest('hex');
const normalizePhone = value => String(value || '').replace(/[\s()-]/g, '');
const validPhone = value => /^\+[1-9]\d{7,14}$/.test(value);
const sendJson = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
async function body(req) { let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 8192) throw new Error('Request too large'); } return raw ? JSON.parse(raw) : {}; }
function limited(key, max, windowMs) { const now = Date.now(); const old = (attempts.get(key) || []).filter(t => now - t < windowMs); if (old.length >= max) return false; old.push(now); attempts.set(key, old); return true; }
async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS snichat_otp (phone text PRIMARY KEY, code_hash text NOT NULL, expires_at timestamptz NOT NULL, tries integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS snichat_identity (phone text PRIMARY KEY, password_hash text NOT NULL, nickname text NOT NULL, matrix_user text UNIQUE, created_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query('ALTER TABLE snichat_identity ADD COLUMN IF NOT EXISTS matrix_user text');
  await pool.query(`CREATE TABLE IF NOT EXISTS snichat_sessions (token_hash text PRIMARY KEY, phone text NOT NULL REFERENCES snichat_identity(phone) ON DELETE CASCADE, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
}
async function deliverOtp(phone, code) {
  if (devOtp && !production) return { delivery: 'development', hint: 'Use the configured development code.' };
  const url = process.env.SMS_PROVIDER_URL, token = process.env.SMS_PROVIDER_TOKEN;
  if (!url || !token) throw new Error('SMS provider is not configured');
  const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ phone, message: `Your Snichat verification code: ${code}` }), signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('SMS provider rejected the request');
  return { delivery: 'sent' };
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
  if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true, service: 'snichat-identity', mode: production ? 'production' : 'development', matrixProvisioningConfigured: Boolean(process.env.MATRIX_BASE_URL && process.env.MATRIX_REGISTRATION_SHARED_SECRET && process.env.MATRIX_SERVER_NAME), smsConfigured: Boolean(process.env.SMS_PROVIDER_URL && process.env.SMS_PROVIDER_TOKEN) });
  if (req.method !== 'POST') return sendJson(res, 404, { error: 'not_found' });
  const data = await body(req);
  const phone = normalizePhone(data.phone);
  if (['/v1/otp/request', '/v1/otp/verify', '/v1/register', '/v1/login'].includes(url.pathname) && !validPhone(phone)) return sendJson(res, 400, { error: 'invalid_phone', hint: 'Use international format, for example +79991234567.' });
  const ip = req.socket.remoteAddress || 'unknown';
  if (url.pathname === '/v1/otp/request') {
    if (!limited('otp:' + phone, 3, 60 * 60 * 1000) || !limited('ip:' + ip, 10, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'rate_limited' });
    const code = devOtp && !production ? String(process.env.OTP_DEV_CODE || '123456') : String(crypto.randomInt(100000, 1000000));
    await pool.query('INSERT INTO snichat_otp(phone, code_hash, expires_at, tries) VALUES($1,$2,now()+($3 * interval \'1 second\'),0) ON CONFLICT(phone) DO UPDATE SET code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at, tries=0', [phone, otpHash(phone, code), ttl]);
    try { const delivery = await deliverOtp(phone, code); return sendJson(res, 200, { ok: true, expiresIn: ttl, ...delivery }); }
    catch (error) { await pool.query('DELETE FROM snichat_otp WHERE phone=$1', [phone]); return sendJson(res, 503, { error: 'sms_unavailable', message: error.message }); }
  }
  if (url.pathname === '/v1/otp/verify') {
    const code = String(data.code || '');
    if (!/^\d{6}$/.test(code)) return sendJson(res, 400, { error: 'invalid_code' });
    const result = await pool.query('SELECT code_hash, expires_at, tries FROM snichat_otp WHERE phone=$1', [phone]);
    const row = result.rows[0];
    if (!row || new Date(row.expires_at).getTime() < Date.now() || row.tries >= 5) return sendJson(res, 400, { error: 'code_expired_or_missing' });
    const supplied = Buffer.from(otpHash(phone, code));
    const expected = Buffer.from(row.code_hash);
    const valid = supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
    if (!valid) { await pool.query('UPDATE snichat_otp SET tries=tries+1 WHERE phone=$1', [phone]); return sendJson(res, 400, { error: 'wrong_code' }); }
    await pool.query('DELETE FROM snichat_otp WHERE phone=$1', [phone]);
    const proof = crypto.randomBytes(32).toString('base64url');
    await pool.query('CREATE TABLE IF NOT EXISTS snichat_verified_phone (proof_hash text PRIMARY KEY, phone text NOT NULL, expires_at timestamptz NOT NULL)');
    await pool.query('INSERT INTO snichat_verified_phone(proof_hash, phone, expires_at) VALUES($1,$2,now()+interval \'10 minutes\')', [crypto.createHash('sha256').update(proof).digest('hex'), phone]);
    return sendJson(res, 200, { ok: true, verificationToken: proof, expiresIn: 600 });
  }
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
    const proof = String(data.verificationToken || '');
    const password = String(data.password || '');
    const nickname = String(data.nickname || '').trim();
    if (password.length < 10 || password.length > 128) return sendJson(res, 400, { error: 'password_length', hint: 'Password must be 10–128 characters.' });
    if (nickname.length < 2 || nickname.length > 32) return sendJson(res, 400, { error: 'invalid_nickname' });
    const proofHash = crypto.createHash('sha256').update(proof).digest('hex');
    const verified = await pool.query('DELETE FROM snichat_verified_phone WHERE proof_hash=$1 AND expires_at>now() RETURNING phone', [proofHash]);
    if (!verified.rowCount) return sendJson(res, 401, { error: 'phone_not_verified' });
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    try { await pool.query('INSERT INTO snichat_identity(phone,password_hash,nickname) VALUES($1,$2,$3)', [verified.rows[0].phone, passwordHash, nickname]); }
    catch (error) { if (error.code === '23505') return sendJson(res, 409, { error: 'account_exists' }); throw error; }
    let matrixProvisioning = 'pending_configuration';
    try { const matrix = await provisionMatrix(verified.rows[0].phone, password); matrixProvisioning = matrix ? 'ready' : 'pending_configuration'; }
    catch (error) { console.error('Matrix account provisioning pending:', error.message); matrixProvisioning = 'retry_on_login'; }
    return sendJson(res, 201, { ok: true, accountCreated: true, matrixProvisioning });
  }
  return sendJson(res, 404, { error: 'not_found' });
}
const server = http.createServer((req, res) => { route(req, res).catch(error => { console.error('identity request failed:', error.message); if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' }); else res.end(); }); });
await init();
server.listen(port, '0.0.0.0', () => console.log(`Snichat identity listening on ${port}`));
