import { afterEach, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { Executor } from '../apps/server/src/executor/executor.js';
import { Paths, type ExecutorConfig } from '../apps/server/src/executor/config.js';
import { createExecutorMcp } from '../apps/server/src/executor/mcp.js';
import { redact, redactText } from '../apps/server/src/executor/redact.js';
import { runJob } from '../apps/server/src/executor/runner.js';
import { ExecutorStore } from '../apps/server/src/executor/store.js';
import type { Decision } from '../apps/server/src/executor/approve.js';

const windows = process.platform === 'win32';
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const done of cleanup.splice(0).reverse()) await done(); });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function fixture(options: { decision?: Decision; fetch?: typeof fetch; config?: Partial<ExecutorConfig> } = {}) {
  const data = mkdtempSync(join(tmpdir(), 'deskpet-exec-data-')), work = mkdtempSync(join(tmpdir(), 'deskpet-exec-work-'));
  const store = new ExecutorStore(data);
  const asked: string[][] = [];
  const config: ExecutorConfig = { machine_id: 'TESTBOX', roots: { WORK: { path: work } }, allowed_executables: [], protected: [], confirm_run: false, ...options.config };
  const executor = new Executor({ store, config, approvalTimeoutMs: 2000, fetch: options.fetch,
    approver: { confirm: async (_title, lines) => { asked.push(lines); return options.decision ?? 'approved'; } },
    // The real launcher starts a detached process; tests run the same runner in-process.
    launch: id => void runJob(store, id, { fetch: options.fetch, secret: async () => 'hf_abcdefghijklmnopqrstuvwxyz012345' }) });
  cleanup.push(async () => { await sleep(50); store.close(); rmSync(data, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); });
  const call = (tool: string, params: any, mutating: boolean, action: () => Promise<any>) => executor.call(tool, params, mutating, action);
  const settle = async (jobId: string, ms = 12_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) { const job = store.job(jobId)!; if (job.ended) return job; }
    throw new Error('job did not end');
  };
  const approved = async (id: string) => {
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(40)) { const state = executor.approvalStatus(id); if (!['waiting_approval', 'running'].includes(state.status)) return state; }
    throw new Error('approval did not settle');
  };
  return { data, work, store, executor, asked, call, settle, approved };
}

it('resolves logical roots and refuses escapes, unknown roots and protected locations', () => {
  const data = mkdtempSync(join(tmpdir(), 'deskpet-exec-paths-')), work = mkdtempSync(join(tmpdir(), 'deskpet-exec-work-'));
  cleanup.push(() => { rmSync(data, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); });
  const paths = new Paths({ machine_id: 'T', roots: { MODELS: { path: work } }, allowed_executables: [], protected: [join(work, 'secret')], confirm_run: false }, data);
  expect(paths.resolve('MODELS:/Anima/x.safetensors')).toBe(join(work, 'Anima', 'x.safetensors'));
  expect(paths.resolve('models:\\a')).toBe(join(work, 'a'));
  expect(() => paths.resolve('MODELS:/../outside')).toThrow(/leaves/);
  expect(() => paths.resolve('NOPE:/a')).toThrow(/No root/);
  expect(() => paths.resolve('relative/path')).toThrow();
  expect(() => paths.open(join(homedir(), '.ssh', 'id_ed25519'))).toThrow(/protected/);
  expect(() => paths.open(join(data, 'executor', 'config.json'))).toThrow(/protected/);
  expect(() => paths.open('MODELS:/secret/key.txt')).toThrow(/protected/);
  expect(paths.mentionsProtected(`type ${join(homedir(), '.ssh', 'id_rsa')}`)).toBe(true);
  expect(paths.mentionsProtected('nvidia-smi')).toBe(false);
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  expect(paths.isProtected(join(local, 'Packages', 'Claude_abc123', 'LocalCache', 'x.json'))).toBe(true);
  expect(paths.isProtected(join(local, 'Packages', 'Microsoft.Paint_abc', 'x.json'))).toBe(false);
  if (windows) {
    // An alias (directory junction) to a protected folder is recognised by its real target.
    mkdirSync(join(work, 'secret'));
    symlinkSync(join(work, 'secret'), join(work, 'alias'), 'junction');
    expect(() => paths.open(join(work, 'alias', 'key.txt'))).toThrow(/protected/);
  }
});

it('masks credentials in text and in parameter objects', () => {
  expect(redactText('Authorization: Bearer abcdefghijklmnopqrstuvwxyz')).not.toContain('abcdefghijklmnop');
  expect(redactText('token hf_abcdefghijklmnopqrstuvwxyz012345 done')).toBe('token [REDACTED] done');
  expect(redactText('HF_TOKEN=supersecretvalue next')).toBe('HF_TOKEN=[REDACTED] next');
  expect(redact({ env: { API_KEY: 'x'.repeat(12), PATH: 'C:\\bin' } })).toEqual({ env: { API_KEY: '[REDACTED]', PATH: 'C:\\bin' } });
});

it.runIf(windows)('runs PowerShell with UTF-8 output and a real exit code', async () => {
  const f = fixture();
  const reply = await f.call('run', {}, true, () => f.executor.run({ runtime: 'powershell', command: "Write-Output '你好 模型'; [Console]::Error.WriteLine('warn'); exit 3", cwd: 'WORK:/' }));
  expect(reply.status).toBe('failed');
  expect(reply.data).toMatchObject({ exit_code: 3, stdout: '你好 模型\r\n' });
  expect((reply.data as any).stderr).toContain('warn');
  expect(readFileSync(join(f.data, 'executor', 'audit', `${new Date().toISOString().slice(0, 7)}.jsonl`), 'utf8')).toContain('"tool":"run"');
}, 30_000);

it.runIf(windows)('stops a command at its timeout and reports it', async () => {
  const f = fixture();
  const reply = await f.call('run', {}, true, () => f.executor.run({ runtime: 'powershell', command: 'Start-Sleep 60', timeout_ms: 1500 }));
  expect(reply.status).toBe('timeout');
  expect(f.store.job(reply.job_id!)!.ended).not.toBeNull();
}, 30_000);

it.runIf(windows)('keeps a job running, reads its log by offset without gaps or repeats, then stops it', async () => {
  const f = fixture();
  const started = await f.call('job_start', {}, true, () => f.executor.jobStart({ runtime: 'powershell', name: '计数', command: '1..200 | % { "行 $_"; Start-Sleep -Milliseconds 100 }' }));
  expect(started).toMatchObject({ ok: true, status: 'queued' });
  const id = started.job_id!;
  let seen = '', offset: number | undefined = 0;
  for (let i = 0; i < 12; i++) {
    await sleep(400);
    const part: { text: string; next_offset: number } = (await f.executor.jobTail(id, 'stdout', offset, 64)).data;
    seen += part.text; offset = part.next_offset;
  }
  const lines = seen.split('\r\n').filter(Boolean);
  expect(lines.length).toBeGreaterThan(3);
  expect(lines).toEqual(lines.map((_, i) => `行 ${i + 1}`));
  expect((await f.executor.jobStatus(id)).status).toBe('running');
  expect((await f.executor.jobList({ name: '计数' })).data.jobs).toHaveLength(1);
  expect((await f.executor.jobStop(id)).status).toBe('cancelled');
}, 40_000);

it('marks a job whose runner vanished as interrupted, and an unclaimed one as failed', () => {
  const f = fixture();
  const job = f.store.createJob('process', 'ghost', {});
  f.store.claim(job.id, 999_999);
  f.store.db.prepare('UPDATE jobs SET heartbeat=? WHERE id=?').run(Date.now() - 60_000, job.id);
  expect(f.store.job(job.id)!.status).toBe('interrupted');
  const stuck = f.store.createJob('process', 'stuck', {});
  f.store.db.prepare('UPDATE jobs SET created=? WHERE id=?').run(Date.now() - 60_000, stuck.id);
  expect(f.store.job(stuck.id)!.status).toBe('failed');
});

it('copies with verification, refuses to overwrite silently, and moves only after the copy checks out', async () => {
  const f = fixture();
  mkdirSync(join(f.work, 'src', 'deep'), { recursive: true });
  writeFileSync(join(f.work, 'src', 'a.bin'), Buffer.alloc(300_000, 7)); writeFileSync(join(f.work, 'src', 'deep', 'b.txt'), '模型');
  const copy = await f.call('fs_copy', {}, true, () => f.executor.fsCopy({ source: 'WORK:/src', destination: 'WORK:/dst', verify: true }));
  const done = await f.settle(copy.job_id!);
  expect(done).toMatchObject({ status: 'completed', progress: { done_bytes: 300_006, total_bytes: 300_006, files: 2, verified: true } });
  expect(readFileSync(join(f.work, 'dst', 'deep', 'b.txt'), 'utf8')).toBe('模型');

  const again = await f.call('fs_copy', {}, true, () => f.executor.fsCopy({ source: 'WORK:/src', destination: 'WORK:/dst' }));
  expect((await f.settle(again.job_id!)).error).toMatch(/already exists/);

  const replace = await f.call('fs_copy', {}, true, () => f.executor.fsCopy({ source: 'WORK:/src/a.bin', destination: 'WORK:/dst/a.bin', overwrite: true, move: true }));
  expect(replace.status).toBe('waiting_approval');
  expect(f.asked[0].join('\n')).toContain(join(f.work, 'dst', 'a.bin'));
  const outcome = await f.approved(replace.approval_id!);
  expect(outcome.status).toBe('approved');
  expect((await f.settle(outcome.job_id)).status).toBe('completed');
  expect(existsSync(join(f.work, 'src', 'a.bin'))).toBe(false);
  expect(existsSync(join(f.work, 'dst', 'a.bin'))).toBe(true);
}, 30_000);

it('asks on this computer before deleting a folder, and a refusal leaves it in place', async () => {
  const refused = fixture({ decision: 'denied' });
  mkdirSync(join(refused.work, 'old')); writeFileSync(join(refused.work, 'old', 'x.txt'), 'x');
  const reply = await refused.call('fs_delete', {}, true, () => refused.executor.fsDelete({ path: 'WORK:/old', permanent: true }));
  expect(reply).toMatchObject({ ok: false, status: 'waiting_approval' });
  expect((await refused.approved(reply.approval_id!)).status).toBe('denied');
  expect(existsSync(join(refused.work, 'old'))).toBe(true);
  expect(refused.asked[0].join('\n')).toMatch(/永久删除.*old[\s\S]*1 个文件/);

  const late = fixture({ decision: 'timeout' });
  mkdirSync(join(late.work, 'old'));
  const waiting = await late.call('fs_delete', {}, true, () => late.executor.fsDelete({ path: 'WORK:/old', permanent: true }));
  expect((await late.approved(waiting.approval_id!)).status).toBe('expired');
  expect(existsSync(join(late.work, 'old'))).toBe(true);

  const allowed = fixture();
  mkdirSync(join(allowed.work, 'old')); writeFileSync(join(allowed.work, 'old', 'x.txt'), 'x');
  const go = await allowed.call('fs_delete', {}, true, () => allowed.executor.fsDelete({ path: 'WORK:/old', permanent: true }));
  expect(await allowed.approved(go.approval_id!)).toMatchObject({ status: 'approved', data: { result: { status: 'completed' } } });
  expect(existsSync(join(allowed.work, 'old'))).toBe(false);
  await expect(allowed.executor.fsDelete({ path: 'WORK:/' })).rejects.toThrow(/root cannot be deleted/);
}, 30_000);

it('finds files by pattern within a limit and hashes a file', async () => {
  const f = fixture();
  mkdirSync(join(f.work, 'm')); for (const name of ['a.safetensors', 'b.safetensors', 'c.txt']) writeFileSync(join(f.work, 'm', name), name);
  const found = await f.executor.fsFind({ base: 'WORK:/', pattern: '**/*.safetensors', limit: 1 });
  expect(found.data.matches).toHaveLength(1); expect(found.data.truncated).toBe(true);
  expect((await f.executor.fsHash({ path: 'WORK:/m/c.txt' })).data).toMatchObject({ sha256: createHash('sha256').update('c.txt').digest('hex') });
  await expect(f.executor.fsFind({ base: 'WORK:/', pattern: '../**' })).rejects.toThrow();
});

it('reaches only loopback HTTP services, refuses redirects and can save a response to a file', async () => {
  const server = createServer((request, response) => {
    if (request.url === '/away') { response.writeHead(302, { location: 'http://example.com/' }); return response.end(); }
    if (request.url === '/image') { response.writeHead(200, { 'content-type': 'image/png' }); return response.end(Buffer.from([1, 2, 3, 4])); }
    let body = ''; request.on('data', c => { body += c; });
    request.on('end', () => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ method: request.method, got: body ? JSON.parse(body) : null })); });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); cleanup.push(() => { server.close(); });
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const f = fixture();
  expect((await f.executor.httpLocal({ url: `${base}/prompt`, json: { prompt: 1 } })).data).toMatchObject({ http_status: 200, json: { method: 'POST', got: { prompt: 1 } } });
  await expect(f.executor.httpLocal({ url: `${base}/away` })).rejects.toThrow(/redirect/i);
  await expect(f.executor.httpLocal({ url: 'http://192.168.1.20:8188/' })).rejects.toThrow(/Only http/);
  await expect(f.executor.httpLocal({ url: 'https://127.0.0.1/' })).rejects.toThrow(/Only http/);
  expect((await f.executor.httpLocal({ url: `${base}/image` })).data).toMatchObject({ body: null });
  expect((await f.executor.httpLocal({ url: `${base}/image`, save_to: 'WORK:/out.png' })).data).toMatchObject({ size_bytes: 4 });
  expect(readFileSync(join(f.work, 'out.png'))).toEqual(Buffer.from([1, 2, 3, 4]));
});

it('resumes an interrupted download from the .part file, verifies it and keeps the token out of every result', async () => {
  const payload = Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 251)), sha256 = createHash('sha256').update(payload).digest('hex');
  const requests: { range: string | null; auth: string | null; host: string }[] = [];
  const fake = (async (input: any, init: any) => {
    const headers = new Headers(init?.headers), range = headers.get('range');
    requests.push({ range, auth: headers.get('authorization'), host: new URL(String(input)).hostname });
    const from = range ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0, first = requests.length === 1;
    // The first response delivers 80 000 bytes and then drops the connection.
    let sent = false;
    const body = new ReadableStream({ async pull(controller) {
      if (!sent) { sent = true; return controller.enqueue(payload.subarray(from, first ? 80_000 : undefined)); }
      // Like a real connection, the failure arrives after the received bytes reached the disk.
      if (first) { await sleep(300); controller.error(new Error('connection reset')); } else controller.close();
    } });
    return new Response(body, { status: range ? 206 : 200, headers: { etag: '"v1"', 'content-length': String(payload.length - from) } });
  }) as typeof fetch;
  const f = fixture({ fetch: fake });
  const started = await f.call('download', {}, true, () => f.executor.download({ huggingface: { repo: 'owner/model', filename: 'model.safetensors', use_token: true }, destination: 'WORK:/', sha256 }));
  const done = await f.settle(started.job_id!, 20_000);
  expect(done).toMatchObject({ status: 'completed', progress: { done_bytes: 200_000, verified: true, sha256 } });
  expect(readFileSync(join(f.work, 'model.safetensors')).equals(payload)).toBe(true);
  expect(existsSync(join(f.work, 'model.safetensors.part'))).toBe(false);
  expect(requests).toHaveLength(2);
  expect(requests[1].range).toBe('bytes=80000-');
  expect(requests[0]).toMatchObject({ host: 'huggingface.co', auth: 'Bearer hf_abcdefghijklmnopqrstuvwxyz012345' });
  expect(JSON.stringify([started, await f.executor.jobStatus(started.job_id!), f.store.job(started.job_id!)])).not.toContain('hf_abc');

  const bad = await f.call('download', {}, true, () => f.executor.download({ url: 'https://files.example/x.bin', destination: 'WORK:/x.bin', sha256: '0'.repeat(64) }));
  expect((await f.settle(bad.job_id!, 20_000)).error).toMatch(/mismatch/);
  expect(existsSync(join(f.work, 'x.bin'))).toBe(false);
  await expect(f.executor.download({ url: 'http://files.example/x.bin', destination: 'WORK:/y.bin' })).rejects.toThrow(/https/);
  const elsewhere = await f.executor.download({ url: 'https://files.example/x.bin', destination: 'WORK:/z.bin' });
  await f.settle(elsewhere.job_id!, 20_000);
  expect(requests.at(-1)!.auth).toBeNull();
}, 60_000);

it.runIf(windows)('asks before a program outside the allowlist, and before every command when confirm_run is on', async () => {
  const f = fixture({ decision: 'denied' });
  const reply = await f.call('run', {}, true, () => f.executor.run({ runtime: 'exe', executable: 'hostname.exe' }));
  expect(reply.status).toBe('waiting_approval');
  expect((await f.approved(reply.approval_id!)).status).toBe('denied');
  expect(f.store.jobs()).toHaveLength(0);

  const listed = fixture({ config: { allowed_executables: ['HOSTNAME.EXE'] } });
  expect((await listed.call('run', {}, true, () => listed.executor.run({ runtime: 'exe', executable: 'hostname.exe' }))).status).toBe('completed');

  const strict = fixture({ config: { confirm_run: true } });
  const asked = await strict.call('run', {}, true, () => strict.executor.run({ runtime: 'cmd', command: 'echo hi' }));
  expect(asked.status).toBe('waiting_approval');
  expect(await strict.approved(asked.approval_id!)).toMatchObject({ status: 'approved', data: { result: { data: { stdout: 'hi\r\n' } } } });
}, 40_000);

it('refuses work after an emergency stop until the Owner resumes, and never targets another machine', async () => {
  const f = fixture();
  const job = f.store.createJob('process', 'x', {}); f.store.claim(job.id, 1);
  expect(f.store.stopAll()).toBe(1);
  expect(f.store.job(job.id)!.stop_requested).toBe(true);
  const blocked = await f.call('run', {}, true, () => f.executor.run({ runtime: 'cmd', command: 'echo no' }));
  expect(blocked).toMatchObject({ ok: false, status: 'denied', error: { code: 'EMERGENCY_STOP' } });
  expect((await f.call('roots_list', {}, false, () => f.executor.rootsList())).ok).toBe(true);
  f.store.resume();
  expect((await f.call('run', { machine_id: 'MSI' }, true, () => f.executor.run({ runtime: 'cmd', command: 'echo no' }))).error?.code).toBe('MACHINE_UNAVAILABLE');
  expect((await f.call('roots_list', { machine_id: 'testbox' }, false, () => f.executor.rootsList())).ok).toBe(true);
  await expect(f.executor.run({ runtime: 'powershell', command: `Get-Content ${join(homedir(), '.ssh', 'id_rsa')}` })).rejects.toThrow(/protected/);
});

it('exposes the tool set over MCP with strict inputs', async () => {
  const f = fixture();
  const server = createExecutorMcp(f.executor), client = new Client({ name: 'executor-unit', version: '1' }), [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a); cleanup.push(async () => { await client.close(); await server.close(); });
  const tools = (await client.listTools()).tools;
  expect(tools.map(t => t.name).sort()).toEqual(['approval_status', 'download', 'fs_copy', 'fs_delete', 'fs_find', 'fs_hash', 'http_local', 'job_list', 'job_start', 'job_status', 'job_stop', 'job_tail', 'roots_list', 'run', 'sysinfo']);
  expect(tools.find(t => t.name === 'sysinfo')!.annotations?.readOnlyHint).toBe(true);
  const roots = await client.callTool({ name: 'roots_list', arguments: {} });
  expect(JSON.parse((roots.content as any)[0].text)).toMatchObject({ ok: true, machine_id: 'TESTBOX', data: { roots: [{ name: 'WORK', available: true }] } });
  const missing = await client.callTool({ name: 'job_status', arguments: { job_id: 'job_nope' } });
  expect(JSON.parse((missing.content as any)[0].text)).toMatchObject({ ok: false, error: { code: 'UNKNOWN_JOB' } });
});
