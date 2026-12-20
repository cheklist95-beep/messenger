'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const html = fs.readFileSync('index.html', 'utf8');
const server = fs.readFileSync('server.js', 'utf8');
const auth = fs.readFileSync('supabase/functions/auth-actions/index.ts', 'utf8');
const send = fs.readFileSync('supabase/functions/send-message/index.ts', 'utf8');
const chat = fs.readFileSync('supabase/functions/chat-actions/index.ts', 'utf8');

function has(source, pattern, message) {
  assert.match(source, pattern, message);
}

has(html, /a\.type\s*=\s*['"]tel['"]/, 'Registration/login must request a phone number.');
has(html, /pw\.type\s*=\s*['"]password['"]/, 'Password input is required.');
has(html, /fetch\(['"]\/auth\/['"]/, 'Client must use server-side register/login.');
has(html, /ls\(['"]me['"],\s*x\)/, 'Remember normalized account phone on this device.');
has(html, /ls\(['"]tok['"],\s*data\.token\)/, 'Remember session token on this device.');
has(html, /ls\(['"]auto['"],\s*['"]1['"]\)/, 'Enable automatic login after successful sign-in.');
has(html, /fetch\(['"]\/auth\/verify['"]/, 'Verify saved session on app restart.');
has(html, /if\(r\.ok\)\{enter\(x,n\);return\}/, 'Enter app automatically when saved session is valid.');
has(html, /\.catch\(\(\)\s*=>showSessionRetry/, 'Network failure must not clear the saved session.');
assert.doesNotMatch(html, /ls\(['\"](?:pw|password)['\"]/, 'Never persist the account password in local storage.');
has(server, /const validPhone=m=>\/\^\\d\{7,15\}\$\/\.test/, 'Server must validate international phone digits.');
has(server, /pw\.length<10\|\|pw\.length>128/, 'Server must enforce password length.');
has(server, /if\(user&&typeof user!=='string'\)/, 'Server must reject duplicate account registration.');
has(server, /passwordHash\(pw,salt\)/, 'Server must hash passwords using scrypt.');
has(server, /tokenHashes\.push\(hashToken\(token\)\)/, 'Server must store only a hash of the session token.');

has(auth, /scrypt\(new TextEncoder\(\)\.encode\(password\), salt, 16384, 8, 1, 64\)/, 'Staging auth must preserve the legacy scrypt parameters.');
has(auth, /action === "register"/, 'Staging auth must support registration.');
has(auth, /action !== "register" && action !== "login"/, 'Staging auth must support login.');
has(auth, /action === "verify" \|\| action === "logout"/, 'Staging auth must verify and revoke sessions.');
has(auth, /hashes\.slice\(-20\)/, 'Keep separate sessions for multiple devices.');
has(auth, /crypto\.getRandomValues\(new Uint8Array\(32\)\)/, 'Each device login must receive a cryptographically random session token.');
has(auth, /v !== hash/, 'Logout must revoke only the current device token.');
has(auth, /response\.status === 409/, 'Duplicate phone registration must be rejected.');
has(send, /chatKey = "group_" \+ groupId/, 'Group send key must match legacy media and history keys.');
has(chat, /chatKey = "group_" \+ groupId/, 'Group edit/delete key must match legacy media and history keys.');

console.log('Snichat phone/password, per-device session and group-key contracts: OK');
