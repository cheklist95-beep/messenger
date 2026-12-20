'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const html = fs.readFileSync('index.html', 'utf8');
const server = fs.readFileSync('server.js', 'utf8');
const auth = fs.readFileSync('supabase/functions/auth-actions/index.ts', 'utf8');
const send = fs.readFileSync('supabase/functions/send-message/index.ts', 'utf8');
const chat = fs.readFileSync('supabase/functions/chat-actions/index.ts', 'utf8');
const native = fs.readFileSync('android/app/src/main/java/com/messenger/cosmic/MainActivity.java', 'utf8');

function has(source, pattern, message) {
  assert.match(source, pattern, message);
}

has(html, /a\.type\s*=\s*['"]tel['"]/, 'Registration/login must request a phone number.');
has(html, /pw\.type\s*=\s*['"]password['"]/, 'Password input is required.');
has(html, /edgeRequest\('\/auth\//, 'Client auth must use the configurable Edge Function transport.');
has(html, /window\.SNICHAT_EDGE_BASE/, 'Supabase endpoint must be explicitly configurable and opt-in.');
has(html, /fn='auth-actions'/, 'Auth requests must route to auth-actions.');
has(html, /fn='send-message'/, 'Message sends must route to send-message.');
has(html, /fn='contacts-profile'/, 'Contacts/profile/presence must route to contacts-profile.');
has(html, /fn='media-actions'/, 'Media requests must route to media-actions.');
has(html, /fn='push-actions'/, 'Push registration must route to push-actions.');
has(send, /functions\/v1\/push-delivery/, 'Message send must trigger the protected push delivery function.');
const push = fs.readFileSync('supabase/functions/push-delivery/index.ts', 'utf8');
const pushActions = fs.readFileSync('supabase/functions/push-actions/index.ts', 'utf8');
has(push, /x-snichat-internal-secret/, 'Push delivery must require the internal shared secret.');
has(push, /fcm\.googleapis\.com\/v1\/projects/, 'Android push must use Firebase Cloud Messaging HTTP v1.');
has(push, /RSASSA-PKCS1-v1_5/, 'FCM service account assertion must be signed with RSA.');
has(pushActions, /rpc\/snichat_push_register/, 'Push registrations must use an atomic database RPC.');
assert.doesNotMatch(pushActions, /snichat_push\?select=web_subscription,fcm_tokens/, 'Push registration must not use a read-modify-write race.');
const pushSql = fs.readFileSync('supabase/migrations/20261220000300_atomic_push_registration.sql', 'utf8');
has(pushSql, /create or replace function public\.snichat_push_register/, 'Atomic push registration migration is required.');
has(pushSql, /limit 10/, 'Only the latest ten FCM device tokens may be retained.');
has(pushSql, /grant execute on function public\.snichat_push_register\(text, text, text, jsonb\) to service_role/, 'Only service role may execute push registration RPC.');
has(html, /fn='sync-inbox'/, 'Inbox polling must route to sync-inbox.');
has(html, /setInterval\(\(\)=>\{if\(!document\.hidden\)pollInbox\(\)\},4000\)/, 'Staging inbox transport must poll for messages when SSE is unavailable.');
has(html, /new EventSource\(/, 'The current backend must retain its existing SSE transport.');
has(html, /function startLegacyRelay\(/, 'Legacy SSE must remain available until the staging endpoint is explicitly configured.');
has(html, /function pollInbox\(/, 'Supabase staging must use inbox polling as its transport.');
has(html, /ls\(['"]me['"],\s*x\)/, 'Remember normalized account phone on this device.');
has(html, /ls\(['"]tok['"],\s*data\.token\)/, 'Remember session token on this device.');
has(html, /ls\(['"]auto['"],\s*['"]1['"]\)/, 'Enable automatic login after successful sign-in.');
has(html, /edgeRequest\('\/auth\/verify'/, 'Verify saved session on app restart through the selected backend.');
has(html, /if\(r\.ok\)\{enter\(x,n\);return\}/, 'Enter app automatically when saved session is valid.');
has(html, /d\.error==='invalid_session'/, 'Invalid staging sessions must return the user to login.');
has(html, /\.catch\(\(\)\s*=>showSessionRetry/, 'Network failure must not clear the saved session.');
assert.doesNotMatch(html, /ls\(['\"](?:pw|password)['\"]/, 'Never persist the account password in local storage.');
has(html, /nativeSessionKeys=new Set\(\['me','nm','tok','auto'\]\)/, 'Android auth session fields must use native secure storage.');
has(html, /bridge\.saveSecureSession\(JSON\.stringify\(data\)\)/, 'Android session writes must go through the native bridge.');
has(html, /frame-src 'none'/, 'Embedded frames must be blocked from accessing the native WebView bridge.');
has(html, /bridge\.saveSecureSession\(JSON\.stringify\(legacy\)\)/, 'Existing Android WebView sessions must migrate into Keystore on upgrade.');
has(html, /localStorage\.removeItem\(key\)/, 'Migrated plaintext session values must be removed from localStorage.');
has(native, /KeyStore\.getInstance\("AndroidKeyStore"\)/, 'Native session encryption must use Android Keystore.');
has(native, /Cipher\.getInstance\("AES\/GCM\/NoPadding"\)/, 'Native session encryption must use authenticated AES-GCM.');
has(native, /getSecureSession\(\)/, 'Native bridge must expose encrypted session read.');
has(native, /saveSecureSession\(String payload\)/, 'Native bridge must expose encrypted session write.');
has(native, /isTrustedAppUrl\(uri\.toString\(\)\)/, 'WebView navigation must be restricted to the trusted app origin.');
has(server, /const validPhone=m=>\/\^\\d\{7,15\}\$\/\.test/, 'Server must validate international phone digits.');
has(server, /pw\.length<10\|\|pw\.length>128/, 'Server must enforce password length.');
has(server, /if\(user&&typeof user!=='string'\)/, 'Server must reject duplicate account registration.');
has(server, /passwordHash\(pw,salt\)/, 'Server must hash passwords using scrypt.');
has(server, /tokenHashes\.push\(hashToken\(token\)\)/, 'Server must store only a hash of the session token.');

has(auth, /scrypt\(new TextEncoder\(\)\.encode\(password\), salt, 16384, 8, 1, 64\)/, 'Staging auth must preserve the legacy scrypt parameters.');
has(auth, /action === "register"/, 'Staging auth must support registration.');
has(auth, /action !== "register" && action !== "login"/, 'Staging auth must support login.');
has(auth, /action === "verify" \|\| action === "logout"/, 'Staging auth must verify and revoke sessions.');
has(auth, /rpc\/snichat_auth_session/, 'Session changes must use atomic database RPCs.');
has(auth, /rpc\/snichat_auth_rate_limit/, 'Login throttling must be shared across Edge Function instances.');
assert.doesNotMatch(auth, /const attempts = new Map/, 'Do not use per-instance memory for production auth throttling.');
has(auth, /crypto\.getRandomValues\(new Uint8Array\(32\)\)/, 'Each device login must receive a cryptographically random session token.');
has(auth, /p_action: "revoke"/, 'Logout must revoke only the current device token hash.');
has(auth, /response\.status === 409/, 'Duplicate phone registration must be rejected.');
has(send, /chatKey = "group_" \+ groupId/, 'Group send key must match legacy media and history keys.');
has(chat, /chatKey = "group_" \+ groupId/, 'Group edit/delete key must match legacy media and history keys.');
const authSql = fs.readFileSync('supabase/migrations/20261220000200_auth_atomicity.sql', 'utf8');
has(authSql, /create or replace function public\.snichat_auth_session/, 'Atomic device-session RPC migration is required.');
has(authSql, /create or replace function public\.snichat_auth_rate_limit/, 'Shared auth rate-limit RPC migration is required.');
has(authSql, /grant execute on function public\.snichat_auth_session\(text, text, text\) to service_role/, 'Only service role may execute session RPC.');
has(authSql, /grant execute on function public\.snichat_auth_rate_limit\(text, integer, integer\) to service_role/, 'Only service role may execute rate-limit RPC.');

const inlineScripts = [];
let scriptCursor = 0;
while (true) {
  const open = html.indexOf('<script', scriptCursor);
  if (open < 0) break;
  const openEnd = html.indexOf('>', open);
  const close = html.indexOf('</script>', openEnd);
  if (openEnd < 0 || close < 0) break;
  const tag = html.slice(open, openEnd + 1);
  if (!tag.includes('src=') && !tag.includes('src =')) inlineScripts.push(html.slice(openEnd + 1, close));
  scriptCursor = close + 9;
}
assert.ok(inlineScripts.length, 'The main client script must be present.');
for (const source of inlineScripts) new Function(source);
new Function(fs.readFileSync('snichat-config.js', 'utf8'));
console.log('Snichat auth, per-device sessions, atomic push registration, transport and group-key contracts: OK');
