// Targeted host regression: malformed requests must not kill the host; background publish failures
// must be error notices, and a later publish must still work. Uses only an isolated fixture profile.
// Run after dotnet build: node tests/shelf-host-protocol.mjs [path-to-lv999-shelf.exe]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const exe = resolve(process.argv[2] ?? 'apps/shelf/LocalShelf.Host/bin/Debug/net8.0/win-x64/lv999-shelf.exe');
const root = mkdtempSync(join(dirname(exe), 'protocol-check-'));
const previewFlag = join(dirname(exe), 'ui-preview.flag');
const addedFlag = !existsSync(previewFlag);
if (addedFlag) writeFileSync(previewFlag, 'isolated protocol test; networking disabled');
const lockedPath = join(root, 'locked.txt');
writeFileSync(lockedPath, 'source must survive failed publication');
const successPath = join(root, 'ok.txt');
writeFileSync(successPath, 'published successfully');

const lockCode = `$stream = [IO.File]::Open('${lockedPath.replaceAll("'", "''")}', [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None); try { [Console]::WriteLine('locked'); [Console]::In.ReadLine() | Out-Null } finally { $stream.Dispose() }`;
const locker = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(lockCode, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const child = spawn(exe, ['--data-dir', join(root, 'profile'), '--downloads', join(root, 'downloads')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
const messages = [];
const waiters = new Set();
const lines = createInterface({ input: child.stdout });
lines.on('line', line => {
  const message = JSON.parse(line); messages.push(message);
  for (const waiter of [...waiters]) waiter();
});
let stderr = '';
child.stderr.on('data', chunk => { stderr += chunk; });
const wait = predicate => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`Host response timed out. ${stderr}`)); }, 10000);
  const check = () => {
    const message = messages.find(predicate);
    if (message) { clearTimeout(timer); waiters.delete(check); resolve(message); }
  };
  waiters.add(check); check();
});
let sequence = 0;
const call = async (method, params = {}) => {
  const id = ++sequence;
  child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  return wait(message => message.id === id);
};

try {
  await Promise.all([
    wait(message => message.event === 'ready'),
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Could not lock the test source.')), 10000);
      locker.stdout.once('data', () => { clearTimeout(timer); resolve(); });
      locker.once('error', error => { clearTimeout(timer); reject(error); });
    }),
  ]);
  child.stdin.write('null\n[]\n');
  await wait(message => message.event === 'notice' && message.error && message.message.includes('格式错误'));
  assert.ok((await call(42)).error, 'wrong-type method must receive an error');
  assert.ok((await call('snapshot', 42)).error, 'wrong-type params must receive an error');
  assert.ok((await call('pull', { mode: 'invalid' })).error, 'unknown pull modes must be rejected');
  assert.equal((await call('publish', { paths: [lockedPath] })).result?.started, 1);
  await wait(message => message.event === 'notice' && message.error === true && message.message.includes('无法共享 locked.txt'));
  assert.equal((await call('publish', { paths: [successPath], retention: '5m' })).result?.started, 1);
  await wait(message => message.event === 'notice' && !message.error && message.message.includes('ok.txt 已共享，保留 5 分钟'));
  const snapshot = (await call('snapshot')).result;
  assert.deepEqual(snapshot.shelf.map(item => item.name), ['ok.txt']);
  assert.ok(existsSync(lockedPath), 'failed publication must preserve the source');
  console.log('PASS malformed requests, mode validation, publish error:true, Chinese notices, recovery after failed publish');
  console.log(`Isolated fixtures: ${root}`);
} finally {
  locker.stdin.end('\n'); child.stdin.end();
  await new Promise(resolve => {
    const timer = setTimeout(() => { child.kill(); locker.kill(); resolve(); }, 2000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
  lines.close();
  if (addedFlag) unlinkSync(previewFlag);
}
