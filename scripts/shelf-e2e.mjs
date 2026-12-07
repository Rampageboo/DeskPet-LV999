// End-to-end check of the LocalShelf host protocol: two isolated hosts on this machine discover each
// other over the LAN stack, pair with the six-digit code, publish, pull, and compare SHA-256.
// Usage: node scripts/shelf-e2e.mjs [path-to-lv999-shelf.exe]
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const exe = resolve(process.argv[2] ?? 'apps/shelf/LocalShelf.Host/bin/Debug/net8.0/win-x64/lv999-shelf.exe');
const root = mkdtempSync(join(tmpdir(), 'shelf-e2e-'));
const deadline = (ms, what) => new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out: ${what}`)), ms));

function host(name) {
  const child = spawn(exe, ['--data-dir', join(root, name), '--downloads', join(root, `${name}-downloads`)], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const pending = new Map(); const waiters = []; let seq = 0; let state = null; const notices = [];
  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line);
    if (message.id !== undefined) { const p = pending.get(message.id); pending.delete(message.id); message.error ? p.reject(new Error(message.error)) : p.resolve(message.result); return; }
    if (message.event === 'fatal') throw new Error(`${name}: ${message.message}`);
    if (message.state) state = message.state;
    if (message.event === 'notice') notices.push(message.message);
    for (const w of [...waiters]) if (w.test()) { waiters.splice(waiters.indexOf(w), 1); w.resolve(); }
  });
  return {
    name, child, notices, get state() { return state; },
    call: (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, method, params }) + '\n'); }),
    until: (test, what, ms = 30000) => test() ? Promise.resolve() : Promise.race([new Promise(resolve => waiters.push({ test, resolve })), deadline(ms, `${name} ${what}`)]),
  };
}

const a = host('a'); const b = host('b');
try {
  await a.until(() => a.state, 'ready'); await b.until(() => b.state, 'ready');
  const aId = () => b.state.devices.find(d => d.fingerprint === a.state.device.fingerprint);
  await b.until(() => aId()?.online, 'discovers a');
  await b.call('pair', { deviceId: aId().id, code: a.state.device.pairCode });
  console.log('paired');

  const payload = randomBytes(2 * 1024 * 1024 + 123);
  const source = join(root, 'payload.bin'); writeFileSync(source, payload);
  await a.call('publish', { paths: [source], retention: '5m' });
  await a.until(() => a.state.shelf.some(f => f.name === 'payload.bin'), 'publishes');
  await b.call('refresh');
  await b.until(() => aId()?.files.some(f => f.name === 'payload.bin'), 'sees payload');
  const file = aId().files.find(f => f.name === 'payload.bin');

  const plan = await b.call('plan_pull', { deviceId: aId().id, fileId: file.id });
  await b.call('pull', { deviceId: aId().id, fileId: file.id, destination: plan.destination, mode: 'new' });
  await b.until(() => b.state.transfers.some(t => t.name === 'payload.bin' && t.status === 'Verified'), 'pull verified', 60000);
  const pulled = readFileSync(plan.destination);
  const same = createHash('sha256').update(pulled).digest('hex') === createHash('sha256').update(payload).digest('hex');
  if (!same) throw new Error('Pulled bytes differ.');

  const again = await b.call('plan_pull', { deviceId: aId().id, fileId: file.id });
  if (again.conflict !== 'identical') throw new Error(`Expected identical conflict, got ${again.conflict}.`);

  await a.call('share_text', { text: 'hello from a', retention: '5m' });
  await b.call('refresh');
  await b.until(() => aId()?.clipboard.some(c => c.kind === 'text'), 'sees clipboard text');
  const clip = await b.call('remote_clipboard', { deviceId: aId().id, itemId: aId().clipboard[0].id });
  if (clip.text !== 'hello from a') throw new Error('Clipboard text differs.');

  console.log(`PASS discovery, pairing, publish, pull ${pulled.length} bytes sha256=ok, identical-skip, clipboard text`);
} catch (error) {
  console.error(error.message);
  console.error('b transfers:', JSON.stringify(b.state?.transfers), 'b notices:', b.notices, 'a notices:', a.notices);
  process.exitCode = 1;
} finally {
  a.child.stdin.end(); b.child.stdin.end();
  await new Promise(r => setTimeout(r, 1500));
  if (existsSync(root)) console.log(`data: ${root}`);
}
