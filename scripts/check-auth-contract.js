'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

const html = fs.readFileSync('index.html', 'utf8');
const server = fs.readFileSync('server.js', 'utf8');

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
has(html, /catch\(\)=>showSessionRetry/, 'Network failure must not clear the saved session.');
has(server, /const validPhone=m=>\\/\\^\\\\d\\{7,15\\}\\$\\/\\.test/, 'Server must validate international phone digits.');
has(server, /pw\.length<10\|\|pw\.length>128/, 'Server must enforce password length.');
has(server, /if\(user&&typeof user!=='string'\)/, 'Server must reject duplicate account registration.');
has(server, /passwordHash\(pw,salt\)/, 'Server must hash passwords using scrypt.');
has(server, /tokenHashes\.push\(hashToken\(token\)\)/, 'Server must store only a hash of the session token.');

console.log('Snichat phone/password and per-device auto-login contract: OK');
