// One runner process supervises one job, so the job survives the MCP session, the console and the pet.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, openSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, parse } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import type { ExecutorStore, Job, JobStatus } from './store.js';

export interface ProcessSpec { file: string; args: string[]; cwd: string; env: Record<string, string>; verbatim?: boolean; timeout_ms?: number }
export interface CopySpec { source: string; destination: string; move: boolean; overwrite: boolean; verify: boolean }
export interface DownloadSpec { url: string; destination: string; overwrite: boolean; sha256?: string; auth?: 'huggingface' }
export interface HashSpec { path: string }

export interface RunnerDeps {
  /** Reads a stored credential by name; never passes through the model. */
  secret?: (name: string) => Promise<string | null>;
  notify?: (text: string, tone: 'done' | 'failed') => void;
  fetch?: typeof fetch;
}

class Stopped extends Error {}

export async function sha256File(path: string, onBytes?: (n: number) => void, stopped?: () => boolean): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { highWaterMark: 4 * 1024 * 1024 })) {
    if (stopped?.()) throw new Stopped();
    hash.update(chunk as Buffer); onBytes?.((chunk as Buffer).length);
  }
  return hash.digest('hex');
}

async function freeBytes(directory: string) {
  try { const s = await statfs(directory); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

export async function runJob(store: ExecutorStore, jobId: string, deps: RunnerDeps = {}): Promise<void> {
  const job = store.job(jobId);
  if (!job || !store.claim(jobId, process.pid)) return;
  let stop = false, progress: any = null;
  let tick = 0;
  // Heartbeat and stop flag every half second; progress is written every two seconds.
  const beat = setInterval(() => {
    try { if (store.beat(jobId, tick++ % 4 === 0 ? progress ?? undefined : undefined)) stop = true; } catch { /* busy database: next tick */ }
  }, 500);
  const stopped = () => stop;
  const set = (value: any) => { progress = value; };
  let status: JobStatus = 'failed', exit: number | null = null, error: string | null = null;
  try {
    if (job.kind === 'process') ({ status, exit } = await runProcess(store, job, stopped));
    else if (job.kind === 'copy') { await runCopy(job.spec, set, stopped); status = 'completed'; }
    else if (job.kind === 'download') { await runDownload(job.spec, set, stopped, deps); status = 'completed'; }
    else if (job.kind === 'hash') {
      const { size } = await stat(job.spec.path); let done = 0;
      const sha256 = await sha256File(job.spec.path, n => set({ done_bytes: done += n, total_bytes: size }), stopped);
      set({ done_bytes: size, total_bytes: size, sha256 }); status = 'completed';
    }
  } catch (caught) {
    if (caught instanceof Stopped) status = 'cancelled';
    else { status = 'failed'; error = caught instanceof Error ? caught.message : 'Unknown failure.'; }
  } finally { clearInterval(beat); }
  store.finish(jobId, status, exit, error, progress ?? undefined);
  if (status === 'completed') deps.notify?.(`任务完成：${job.name}`, 'done');
  else if (status !== 'cancelled') deps.notify?.(`任务${status === 'timeout' ? '超时' : '失败'}：${job.name}`, 'failed');
}

function killTree(pid: number) {
  return new Promise<void>(done => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => done()));
}

async function runProcess(store: ExecutorStore, job: Job, stopped: () => boolean) {
  const spec = job.spec as ProcessSpec;
  const out = openSync(store.logPath(job.id, 'out'), 'w'), err = openSync(store.logPath(job.id, 'err'), 'w');
  try {
    const child = spawn(spec.file, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ['ignore', out, err], windowsHide: true,
      windowsVerbatimArguments: spec.verbatim === true });
    return await new Promise<{ status: JobStatus; exit: number | null }>((done, fail) => {
      let reason: JobStatus | null = null;
      const started = Date.now();
      const watch = setInterval(() => {
        if (reason || !child.pid) return;
        if (stopped()) reason = 'cancelled';
        else if (spec.timeout_ms && Date.now() - started > spec.timeout_ms) reason = 'timeout';
        if (reason) void killTree(child.pid);
      }, 250);
      child.once('spawn', () => { try { store.beat(job.id, undefined, child.pid); } catch { /* reported by the next heartbeat */ } });
      child.once('error', e => { clearInterval(watch); fail(new Error(`Could not start ${spec.file}: ${e.message}`)); });
      child.once('close', code => { clearInterval(watch); done({ status: reason ?? (code === 0 ? 'completed' : 'failed'), exit: code }); });
    });
  } finally { closeSync(out); closeSync(err); }
}

async function walk(root: string): Promise<{ files: { from: string; rel: string; size: number }[]; total: number }> {
  const files: { from: string; rel: string; size: number }[] = []; let total = 0;
  const visit = async (dir: string, rel: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const from = join(dir, entry.name), next = rel ? join(rel, entry.name) : entry.name;
      // Links and junctions are skipped: following them could leave the folder being copied.
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await visit(from, next);
      else if (entry.isFile()) { const { size } = await stat(from); files.push({ from, rel: next, size }); total += size; }
    }
  };
  await visit(root, '');
  return { files, total };
}

async function copyOne(from: string, to: string, onBytes: (n: number) => void, stopped: () => boolean) {
  await mkdir(dirname(to), { recursive: true });
  const meter = new Transform({ transform(chunk, _enc, next) {
    if (stopped()) return next(new Stopped());
    onBytes(chunk.length); next(null, chunk);
  } });
  try { await pipeline(createReadStream(from, { highWaterMark: 4 * 1024 * 1024 }), meter, createWriteStream(to, { flags: 'wx' })); }
  catch (caught) { await unlink(to).catch(() => {}); throw caught; }
}

async function runCopy(spec: CopySpec, set: (p: any) => void, stopped: () => boolean) {
  const source = await lstat(spec.source);
  if (source.isSymbolicLink()) throw new Error('The source is a link; copy its target instead.');
  const exists = await lstat(spec.destination).then(() => true, () => false);
  if (exists && !spec.overwrite) throw new Error('The destination already exists. Pass overwrite to replace it.');
  const sameVolume = parse(spec.source).root.toLowerCase() === parse(spec.destination).root.toLowerCase();
  if (spec.move && sameVolume && !exists) {
    await mkdir(dirname(spec.destination), { recursive: true });
    await rename(spec.source, spec.destination);
    return set({ done_bytes: source.size, total_bytes: source.size, files: 1, moved: true });
  }
  const plan = source.isDirectory() ? await walk(spec.source)
    : { files: [{ from: spec.source, rel: '', size: source.size }], total: source.size };
  const free = await freeBytes(dirname(spec.destination)).catch(() => null);
  if (free !== null && free < plan.total) throw new Error(`Not enough space: ${plan.total} bytes needed, ${free} free.`);
  if (exists) await rm(spec.destination, { recursive: true });
  let done = 0; const started = Date.now();
  const report = (extra: object = {}) => set({ done_bytes: done, total_bytes: plan.total, files: plan.files.length,
    bytes_per_second: Math.round(done / Math.max(1, (Date.now() - started) / 1000)), ...extra });
  for (const file of plan.files) {
    const to = file.rel ? join(spec.destination, file.rel) : spec.destination;
    await copyOne(file.from, to, n => { done += n; report(); }, stopped);
  }
  if (source.isDirectory() && !plan.files.length) await mkdir(spec.destination, { recursive: true });
  // A move deletes the source, so it is always checked first.
  if (spec.verify || spec.move) {
    report({ phase: 'verifying' });
    for (const file of plan.files) {
      const to = file.rel ? join(spec.destination, file.rel) : spec.destination;
      if (await sha256File(file.from, undefined, stopped) !== await sha256File(to, undefined, stopped))
        throw new Error(`Verification failed for ${file.rel || spec.source}. The source was left in place.`);
    }
  }
  if (spec.move) await rm(spec.source, { recursive: true });
  report({ verified: spec.verify || spec.move, moved: spec.move });
}

const HF_HOST = /(^|\.)huggingface\.co$/i;

async function runDownload(spec: DownloadSpec, set: (p: any) => void, stopped: () => boolean, deps: RunnerDeps) {
  const request = deps.fetch ?? fetch;
  const part = `${spec.destination}.part`, note = `${part}.json`;
  if (!spec.overwrite && await stat(spec.destination).then(() => true, () => false)) throw new Error('The destination already exists. Pass overwrite to replace it.');
  await mkdir(dirname(spec.destination), { recursive: true });
  const headers: Record<string, string> = {};
  if (spec.auth === 'huggingface') {
    // The credential is attached to the first request only; fetch drops it on a redirect to another origin.
    if (!HF_HOST.test(new URL(spec.url).hostname)) throw new Error('The Hugging Face token is only sent to huggingface.co.');
    const token = await deps.secret?.('huggingface');
    if (!token) throw new Error('No Hugging Face token is stored on this computer. Add one in the pet console.');
    headers.authorization = `Bearer ${token}`;
  }
  let total: number | null = null; const started = Date.now(); let session = 0;
  for (let attempt = 0; ; attempt++) {
    if (stopped()) throw new Stopped();
    let have = await stat(part).then(s => s.size, () => 0);
    const saved = have ? await readFile(note, 'utf8').then(JSON.parse, () => null) : null;
    const validator: string | undefined = saved?.url === spec.url ? saved.etag ?? saved.last_modified : undefined;
    // Without a validator the server copy cannot be proven unchanged, so the download restarts.
    if (have && !validator) { await unlink(part).catch(() => {}); have = 0; }
    try {
      const response = await request(spec.url, { redirect: 'follow',
        headers: { ...headers, ...(have ? { range: `bytes=${have}-`, 'if-range': validator! } : {}) } });
      if (response.status === 416 && have) { await unlink(part).catch(() => {}); continue; }
      if (!response.ok || !response.body) throw Object.assign(new Error(`The server answered ${response.status}.`), { fatal: response.status < 500 && response.status !== 429 });
      const resumed = response.status === 206;
      if (!resumed) have = 0;
      const length = Number(response.headers.get('content-length'));
      total = Number.isFinite(length) && length > 0 ? have + length : null;
      if (total !== null) {
        const free = await freeBytes(dirname(part));
        if (free !== null && free < total - have) throw Object.assign(new Error(`Not enough space: ${total - have} bytes needed, ${free} free.`), { fatal: true });
      }
      await writeFile(note, JSON.stringify({ url: spec.url, etag: response.headers.get('etag'), last_modified: response.headers.get('last-modified'), total }));
      const file = createWriteStream(part, { flags: resumed ? 'a' : 'w' });
      let done = have;
      const meter = new Transform({ transform(chunk, _enc, next) {
        if (stopped()) return next(new Stopped());
        done += chunk.length; session += chunk.length;
        set({ done_bytes: done, total_bytes: total, bytes_per_second: Math.round(session / Math.max(1, (Date.now() - started) / 1000)), resumed });
        next(null, chunk);
      } });
      await pipeline(response.body as any, meter, file);
      if (total !== null && done !== total) throw new Error('The connection closed early.');
      break;
    } catch (caught: any) {
      if (caught instanceof Stopped || caught?.fatal || attempt >= 5) throw caught;
      await new Promise(r => setTimeout(r, Math.min(30_000, 1000 * 2 ** attempt)));
    }
  }
  const size = (await stat(part)).size;
  let sha256: string | undefined;
  if (spec.sha256) {
    set({ done_bytes: size, total_bytes: size, phase: 'verifying' });
    sha256 = await sha256File(part, undefined, stopped);
    if (sha256 !== spec.sha256.toLowerCase()) {
      await unlink(part).catch(() => {}); await unlink(note).catch(() => {});
      throw new Error(`SHA-256 mismatch: got ${sha256}. The partial file was removed.`);
    }
  }
  if (spec.overwrite) await rm(spec.destination, { force: true });
  await rename(part, spec.destination);
  await unlink(note).catch(() => {});
  set({ done_bytes: size, total_bytes: size, ...(sha256 ? { sha256, verified: true } : { verified: false }) });
}
