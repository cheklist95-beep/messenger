const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const server = fs.readFileSync('server.js', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
const backup = fs.readFileSync('backup.html', 'utf8');
const securityPlan = fs.readFileSync('SECURITY_AND_RELEASE_PLAN.md', 'utf8');

new vm.Script(server, { filename: 'server.js' });
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
assert.ok(scripts.length > 0, 'index.html must contain its application script');
scripts.forEach((match, index) => new vm.Script(match[1], { filename: 'index.html:inline-script-' + index }));
[...backup.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].forEach((match, index) => new vm.Script(match[1], { filename: 'backup.html:inline-script-' + index }));

assert.match(server, /u\.pathname===['"]\/auth\/password\/change['"]/);
assert.match(server, /if\(u\.pathname===['"]\/auth\/password\/change['"]\)\{\s*if\(!auth\(b\.me,b\.tok\)\)/);
assert.match(server, /if\(u\.pathname===['"]\/auth\/account\/delete['"]\)\{\s*if\(!auth\(b\.me,b\.tok\)\)/);
assert.match(server, /if\(u\.pathname===['"]\/backup\/export['"]\)\{\s*if\(!auth\(b\.me,b\.tok\)\)/);
assert.match(server, /user\.tokenHashes=\[hashToken\(token\)\]/);
assert.match(server, /u\.pathname===['"]\/auth\/account\/delete['"]/);
assert.match(server, /formatVersion:2/);
assert.match(server, /const \{salt,passwordHash,tokenHash,tokenHashes,...safeAccount\}=user/);
assert.doesNotMatch(server, /res\.end\(JSON\.stringify\(\{createdAt:new Date\(\)\.toISOString\(\),database:db\}\)\)/);
assert.match(server, /redis\.call\('INCR'/);
assert.match(server, /redis\.call\('PEXPIRE'/);
assert.match(backup, /только ваших данных/);
assert.match(securityPlan, /current Snichat messages are \*\*not end-to-end encrypted\*\*/i);
console.log('Snichat static security checks passed.');
