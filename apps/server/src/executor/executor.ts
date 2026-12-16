// The executor's operations and their permission rules. The MCP server, the console and the tests all call this
// class; nothing here knows which client is asking.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { glob, lstat, open, readdir, readFile, rm, stat, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ExecutorError, Paths, type ExecutorConfig } from './config.js';
import { notifyPet, type Approver } from './approve.js';
import { redact, redactText } from './redact.js';
import { sha256File, type ProcessSpec } from './runner.js';
import { FINAL, type ExecutorStore, type Job, type JobStatus } from './store.js';
import { SECTIONS, sysinfo, type Section } from './sysinfo.js';

export interface Reply {
  ok: boolean; status: string; machine_id: string;
  job_id?: string; approval_id?: string; data?: unknown; error?: { code: string; message: string }; warnings?: string[];
}
export interface ExecutorDeps {
  store: ExecutorStore; config: ExecutorConfig; approver: Approver;
  /** Starts the detached runner for a queued job. */
  launch: (jobId: string) => void;
  approvalTimeoutMs?: number;
  fetch?: typeof fetch;
}
export type Runtime = 'powershell' | 'pwsh' | 'cmd' | 'python' | 'exe';
export interface CommandInput {
  runtime: Runtime; command?: string; executable?: string; args?: string[]; cwd?: string; env?: Record<string, string>;
}

const SYSTEM = process.env.SystemRoot ?? 'C:\\Windows';
const UTF8 = '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding;';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class Executor {
  readonly store: ExecutorStore;
  readonly paths: Paths;
  private readonly approvalTimeout: number;
  constructor(private readonly deps: ExecutorDeps) {
    this.store = deps.store;
    this.paths = new Paths(deps.config, deps.store.dataDir);
    this.approvalTimeout = deps.approvalTimeoutMs ?? 120_000;
  }
  get machine() { return this.deps.config.machine_id; }

  /** Every tool call passes through here: target check, emergency stop, audit, uniform errors. */
  async call(tool: string, params: any, mutating: boolean, action: () => Promise<Omit<Reply, 'machine_id'>>): Promise<Reply> {
    const started = Date.now();
    let reply: Reply;
    try {
      const target = params?.machine_id;
      if (target && target !== 'local' && target.toLowerCase() !== this.machine.toLowerCase())
        throw new ExecutorError('MACHINE_UNAVAILABLE', `This executor is ${this.machine}. Forwarding to other computers is not available yet.`);
      if (mutating && this.store.halted)
        throw new ExecutorError('EMERGENCY_STOP', 'The Owner stopped all executor work on this computer. Only they can resume it, in the pet console.');
      reply = { ...await action(), machine_id: this.machine };
    } catch (caught) {
      const known = caught instanceof ExecutorError;
      reply = { ok: false, status: known && ['PROTECTED_PATH', 'EMERGENCY_STOP'].includes(caught.code) ? 'denied' : 'failed', machine_id: this.machine,
        error: { code: known ? caught.code : 'FAILED', message: redactText(caught instanceof Error ? caught.message : 'Unknown failure.') } };
    }
    try { this.store.audit({ tool, params, status: reply.status, duration_ms: Date.now() - started, job_id: reply.job_id, approval_id: reply.approval_id, error: reply.error?.code }); }
    catch { if (mutating && reply.ok) reply.warnings = [...(reply.warnings ?? []), 'The audit log could not be written.']; }
    return redact(reply);
  }

  /** Returns at once; the dialog, the decision and the approved action continue in the background. */
  private askOwner(tool: string, lines: string[], action: () => Promise<Omit<Reply, 'machine_id'>>): Omit<Reply, 'machine_id'> {
    const approval = this.store.createApproval(tool, lines.join('\n'), this.approvalTimeout);
    void notifyPet(this.store.dataDir, 'Claude 在等你确认一个操作', 'ask');
    void this.deps.approver.confirm('DeskPet · Claude 请求确认', [...lines, '', '允许这一次操作吗？'], this.approvalTimeout).then(async decision => {
      if (decision !== 'approved') return void this.store.resolveApproval(approval.id, decision === 'timeout' ? 'expired' : 'denied');
      // Emergency stop also refuses pending confirmations; do not run what was refused meanwhile.
      if (this.store.approval(approval.id)?.status !== 'pending' || !this.store.resolveApproval(approval.id, 'approved')) return;
      let outcome: Omit<Reply, 'machine_id'>;
      try { outcome = await action(); }
      catch (caught) { outcome = { ok: false, status: 'failed', error: { code: caught instanceof ExecutorError ? caught.code : 'FAILED', message: caught instanceof Error ? caught.message : 'Unknown failure.' } }; }
      this.store.resolveApproval(approval.id, 'approved', redact(outcome));
      try { this.store.audit({ tool: `${tool}:approved`, params: { approval_id: approval.id }, status: outcome.status, duration_ms: 0, job_id: outcome.job_id }); } catch { /* reported with the next call */ }
    }).catch(() => void this.store.resolveApproval(approval.id, 'denied'));
    return { ok: false, status: 'waiting_approval', approval_id: approval.id,
      data: { expires_in_seconds: Math.round(this.approvalTimeout / 1000), next: 'A confirmation dialog is open on this computer. Poll approval_status; do not repeat the request.' } };
  }

  approvalStatus(id: string) {
    const approval = this.store.approval(id);
    if (!approval) throw new ExecutorError('UNKNOWN_APPROVAL', 'No such approval on this computer.');
    const running = approval.status === 'approved' && !approval.result;
    return { ok: approval.status === 'approved', status: running ? 'running' : approval.status === 'pending' ? 'waiting_approval' : approval.status,
      approval_id: id, job_id: approval.result?.job_id, data: { request: approval.summary, result: approval.result } };
  }

  // ---- commands and jobs ----

  private resolveProgram(name: string): string {
    return /^[A-Za-z][A-Za-z0-9_]+:[\\/]/.test(name) || isAbsolute(name) ? this.paths.open(name) : name;
  }

  private processSpec(input: CommandInput, timeoutMs?: number): { spec: ProcessSpec; display: string; outsideAllowlist: boolean } {
    const cwd = input.cwd ? this.paths.open(input.cwd) : homedir();
    if (!existsSync(cwd)) throw new ExecutorError('INVALID_PATH', `Working directory ${cwd} does not exist.`);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    // Windows variable names are case-insensitive: reuse the existing spelling instead of adding a duplicate.
    for (const [key, value] of Object.entries({ ...input.env, ...(input.runtime === 'python' ? { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' } : {}) }))
      env[Object.keys(env).find(existing => existing.toLowerCase() === key.toLowerCase()) ?? key] = value;
    const args = input.args ?? [], command = input.command ?? '';
    let file: string, argv: string[], verbatim = false, outsideAllowlist = false;
    if (input.runtime === 'powershell' || input.runtime === 'pwsh') {
      if (!command) throw new ExecutorError('INVALID_INPUT', 'command is required for PowerShell.');
      file = input.runtime === 'pwsh' ? 'pwsh.exe' : join(SYSTEM, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      argv = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', UTF8 + command];
    } else if (input.runtime === 'cmd') {
      if (!command) throw new ExecutorError('INVALID_INPUT', 'command is required for cmd.');
      file = join(SYSTEM, 'System32', 'cmd.exe'); verbatim = true;
      argv = ['/d', '/s', '/c', `"chcp 65001>nul & ${command}"`];
    } else if (input.runtime === 'python') {
      file = this.resolveProgram(input.executable ?? 'python');
      argv = command ? ['-c', command, ...args] : args;
      if (!argv.length) throw new ExecutorError('INVALID_INPUT', 'Pass command (inline code) or args (script and arguments).');
    } else {
      if (!input.executable) throw new ExecutorError('INVALID_INPUT', 'executable is required for runtime "exe".');
      file = this.resolveProgram(input.executable); argv = args;
      const allowed = this.deps.config.allowed_executables.map(entry => entry.toLowerCase());
      outsideAllowlist = !allowed.includes(file.toLowerCase()) && !allowed.includes(basename(file).toLowerCase());
    }
    const display = input.runtime === 'powershell' || input.runtime === 'pwsh' || input.runtime === 'cmd'
      ? `${input.runtime}> ${command}` : [file, ...argv].join(' ');
    if (this.paths.mentionsProtected(`${display} ${Object.values(input.env ?? {}).join(' ')}`))
      throw new ExecutorError('PROTECTED_PATH', 'The command names a protected location.');
    return { spec: { file, args: argv, cwd, env, verbatim, timeout_ms: timeoutMs }, display, outsideAllowlist };
  }

  private launchJob(kind: Job['kind'], name: string, spec: unknown): Job {
    const job = this.store.createJob(kind, name, spec);
    this.deps.launch(job.id);
    return job;
  }

  private needsConfirmation(outsideAllowlist: boolean) { return outsideAllowlist || this.deps.config.confirm_run; }

  async run(input: CommandInput & { timeout_ms?: number; max_output_bytes?: number; keep_running?: boolean }) {
    const timeout = Math.min(Math.max(input.timeout_ms ?? 30_000, 1000), 110_000), limit = Math.min(input.max_output_bytes ?? 16_384, 131_072);
    // keep_running hands the process over to the job system at the timeout; otherwise the runner kills it.
    const { spec, display, outsideAllowlist } = this.processSpec(input, input.keep_running ? undefined : timeout);
    const execute = async (): Promise<Omit<Reply, 'machine_id'>> => {
      const job = this.launchJob('process', display.slice(0, 120), spec);
      // Without keep_running the runner ends the process at the timeout; allow it a moment to record that.
      const deadline = Date.now() + timeout + (input.keep_running ? 0 : 3000);
      let current = job;
      while (!FINAL.includes(current.status) && Date.now() < deadline) { await sleep(120); current = this.store.job(job.id)!; }
      const [stdout, stderr] = await Promise.all([this.tail(job.id, 'out', undefined, limit), this.tail(job.id, 'err', undefined, limit)]);
      const data = { exit_code: current.exit_code, stdout: stdout.text, stderr: stderr.text, stdout_bytes: stdout.size, stderr_bytes: stderr.size,
        truncated: stdout.offset > 0 || stderr.offset > 0, ...(current.error ? { detail: current.error } : {}) };
      if (!FINAL.includes(current.status))
        return { ok: true, status: 'running', job_id: job.id, data: { ...data, next: 'Still running as a job. Use job_status / job_tail / job_stop.' } };
      return { ok: current.status === 'completed', status: current.status, job_id: job.id, data,
        ...(current.status === 'timeout' ? { warnings: [`Stopped after ${timeout} ms. Use job_start for long work.`] } : {}) };
    };
    if (this.needsConfirmation(outsideAllowlist)) return this.askOwner('run', [`执行命令：${display}`, `工作目录：${spec.cwd}`], execute);
    return execute();
  }

  async jobStart(input: CommandInput & { name?: string; timeout_ms?: number }) {
    const { spec, display, outsideAllowlist } = this.processSpec(input, input.timeout_ms);
    const execute = async () => this.started(this.launchJob('process', input.name ?? display.slice(0, 120), spec));
    if (this.needsConfirmation(outsideAllowlist)) return this.askOwner('job_start', [`启动后台任务：${display}`, `工作目录：${spec.cwd}`], execute);
    return execute();
  }

  private started(job: Job): Omit<Reply, 'machine_id'> {
    return { ok: true, status: 'queued', job_id: job.id, data: { name: job.name, next: 'Poll job_status; read output with job_tail.' } };
  }

  private view(job: Job) {
    const end = job.ended ?? Date.now();
    return { job_id: job.id, name: job.name, kind: job.kind, status: job.status, pid: job.pid,
      created: new Date(job.created).toISOString(), elapsed_seconds: job.started ? Math.round((end - job.started) / 1000) : 0,
      exit_code: job.exit_code, progress: job.progress, error: job.error, stop_requested: job.stop_requested };
  }

  private need(jobId: string): Job {
    const job = this.store.job(jobId);
    if (!job) throw new ExecutorError('UNKNOWN_JOB', 'No such job on this computer. Call job_list.');
    return job;
  }

  async jobStatus(jobId: string) {
    const job = this.need(jobId);
    const [out, err] = job.kind === 'process' ? await Promise.all([this.tail(jobId, 'out', undefined, 2048), this.tail(jobId, 'err', undefined, 1024)]) : [null, null];
    return { ok: true, status: job.status, job_id: jobId, data: { ...this.view(job),
      ...(out ? { recent_stdout: out.text, stdout_bytes: out.size, recent_stderr: err!.text, stderr_bytes: err!.size } : {}) } };
  }

  async jobList(filter: { status?: JobStatus; name?: string; limit?: number }) {
    return { ok: true, status: 'completed', data: { jobs: this.store.jobs(filter).map(job => this.view(job)) } };
  }

  /** Bytes from `offset`, or the last `limit` bytes when no offset is given. Never splits a UTF-8 character. */
  private async tail(jobId: string, stream: 'out' | 'err', offset: number | undefined, limit: number) {
    const file = await open(this.store.logPath(jobId, stream), 'r').catch(() => null);
    if (!file) return { text: '', offset: 0, next_offset: 0, size: 0 };
    try {
      const { size } = await file.stat();
      let from = Math.min(offset ?? Math.max(0, size - limit), size);
      const buffer = Buffer.alloc(Math.min(limit, size - from));
      await file.read(buffer, 0, buffer.length, from);
      let start = 0, end = buffer.length;
      if (offset === undefined) while (start < end && (buffer[start] & 0xC0) === 0x80) start++;
      // Hold back a trailing character whose remaining bytes have not been written yet.
      if (from + end === size || end === limit) {
        let lead = end - 1;
        while (lead >= start && lead > end - 4 && (buffer[lead] & 0xC0) === 0x80) lead--;
        if (lead >= start) {
          const b = buffer[lead], need = b >= 0xF0 ? 4 : b >= 0xE0 ? 3 : b >= 0xC0 ? 2 : 1;
          if (end - lead < need) end = lead;
        }
      }
      from += start;
      return { text: redactText(buffer.subarray(start, end).toString('utf8')), offset: from, next_offset: from + (end - start), size };
    } finally { await file.close(); }
  }

  async jobTail(jobId: string, stream: 'stdout' | 'stderr', offset?: number, maxBytes?: number) {
    const job = this.need(jobId);
    const part = await this.tail(jobId, stream === 'stderr' ? 'err' : 'out', offset, Math.min(maxBytes ?? 32_768, 131_072));
    return { ok: true, status: job.status, job_id: jobId, data: { stream, ...part, more: part.next_offset < part.size } };
  }

  async jobStop(jobId: string) {
    const job = this.need(jobId);
    if (FINAL.includes(job.status)) return { ok: true, status: job.status, job_id: jobId, data: { note: 'The job had already ended.' } };
    this.store.requestStop(jobId);
    for (let i = 0; i < 40; i++) { await sleep(150); if (FINAL.includes(this.store.job(jobId)!.status)) break; }
    const after = this.store.job(jobId)!;
    return { ok: true, status: after.status, job_id: jobId, data: FINAL.includes(after.status) ? this.view(after) : { note: 'Stop requested; the process tree is still exiting.' } };
  }

  // ---- files ----

  async fsCopy(input: { source: string; destination: string; move?: boolean; overwrite?: boolean; verify?: boolean }) {
    const source = this.paths.open(input.source), destination = this.paths.open(input.destination);
    const info = await lstat(source).catch(() => { throw new ExecutorError('NOT_FOUND', `${source} does not exist.`); });
    if (destination.toLowerCase() === source.toLowerCase() || destination.toLowerCase().startsWith(source.toLowerCase() + '\\'))
      throw new ExecutorError('INVALID_PATH', 'The destination is the source or lies inside it.');
    const spec = { source, destination, move: input.move === true, overwrite: input.overwrite === true, verify: input.verify === true };
    const execute = async () => this.started(this.launchJob('copy', `${spec.move ? '移动' : '复制'} ${basename(source)}`, spec));
    // Replacing something that exists destroys data; ask first, with the exact paths.
    if (spec.overwrite && existsSync(destination))
      return this.askOwner('fs_copy', [`${spec.move ? '移动' : '复制'}并覆盖已有的目标`, `来源：${source}`, `目标：${destination}`, info.isDirectory() ? '目标文件夹会被整个替换，无法恢复。' : '目标文件会被替换，无法恢复。'], execute);
    return execute();
  }

  private async measure(path: string, cap = 20_000) {
    let files = 0, bytes = 0, capped = false;
    const visit = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (files >= cap) { capped = true; return; }
        const full = join(dir, entry.name);
        if (entry.isDirectory() && !entry.isSymbolicLink()) await visit(full);
        else { files++; bytes += await stat(full).then(s => s.size, () => 0); }
      }
    };
    await visit(path);
    return { files, bytes, capped };
  }

  /** Only fixed local disks have a recycle bin; on a share the shell would delete permanently without saying so. */
  private async recyclable(path: string): Promise<boolean> {
    const root = parse(path).root;
    if (root.startsWith('\\\\')) return false;
    const type = await this.powershell(`[IO.DriveInfo]::new($env:DESKPET_PATH).DriveType`, root).catch(() => '');
    return type.trim() === 'Fixed';
  }

  private powershell(script: string, path: string): Promise<string> {
    return new Promise((done, fail) => {
      const child = spawn(join(SYSTEM, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop';${script}`],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, DESKPET_PATH: path } });
      let out = ''; child.stdout.on('data', chunk => { out += chunk; });
      child.once('error', fail);
      child.once('exit', code => code === 0 ? done(out) : fail(new ExecutorError('FAILED', 'Windows refused the operation.')));
    });
  }

  async fsDelete(input: { path: string; permanent?: boolean }) {
    const path = this.paths.open(input.path);
    const info = await lstat(path).catch(() => { throw new ExecutorError('NOT_FOUND', `${path} does not exist.`); });
    if (parse(path).root.toLowerCase() === path.toLowerCase() || Object.values(this.deps.config.roots).some(r => r.path.toLowerCase() === path.toLowerCase()))
      throw new ExecutorError('PROTECTED_PATH', 'A drive or a configured root cannot be deleted.');
    const folder = info.isDirectory() && !info.isSymbolicLink();
    const recycle = !input.permanent && await this.recyclable(path);
    const execute = async (): Promise<Omit<Reply, 'machine_id'>> => {
      if (recycle) await this.powershell(`Add-Type -AssemblyName Microsoft.VisualBasic;[Microsoft.VisualBasic.FileIO.FileSystem]::${folder ? 'DeleteDirectory' : 'DeleteFile'}($env:DESKPET_PATH,'OnlyErrorDialogs','SendToRecycleBin')`, path);
      else await rm(path, { recursive: folder });
      return { ok: true, status: 'completed', data: { path, recoverable: recycle, where: recycle ? 'Recycle Bin' : null } };
    };
    if (!folder && recycle) return execute();
    const size = folder ? await this.measure(path) : { files: 1, bytes: info.size, capped: false };
    const lines = [`${recycle ? '删除到回收站' : '永久删除'}：${path}`,
      `${folder ? '文件夹' : '文件'}，${size.capped ? '超过 ' : ''}${size.files} 个文件，约 ${(size.bytes / 1048576).toFixed(1)} MB`,
      recycle ? '可以从回收站恢复。' : input.permanent ? '无法恢复。' : '这个位置没有回收站，删除后无法恢复。'];
    return this.askOwner('fs_delete', lines, execute);
  }

  async fsHash(input: { path: string }) {
    const path = this.paths.open(input.path);
    const info = await stat(path).catch(() => { throw new ExecutorError('NOT_FOUND', `${path} does not exist.`); });
    if (!info.isFile()) throw new ExecutorError('INVALID_PATH', 'Only a file can be hashed.');
    if (info.size > 1024 ** 3) return this.started(this.launchJob('hash', `SHA-256 ${basename(path)}`, { path }));
    return { ok: true, status: 'completed', data: { path, size_bytes: info.size, sha256: await sha256File(path) } };
  }

  async fsFind(input: { base: string; pattern: string; limit?: number }) {
    const base = this.paths.open(input.base), limit = Math.min(input.limit ?? 200, 1000), deadline = Date.now() + 20_000;
    if (isAbsolute(input.pattern) || input.pattern.split(/[\\/]/).includes('..')) throw new ExecutorError('INVALID_INPUT', 'pattern is relative to base and cannot contain "..".');
    const matches: { path: string; size_bytes: number | null; modified: string | null; directory: boolean }[] = [];
    let truncated = false;
    for await (const relative of glob(input.pattern.replaceAll('\\', '/'), { cwd: base })) {
      if (matches.length >= limit || Date.now() > deadline) { truncated = true; break; }
      const full = join(base, relative);
      if (this.paths.isProtected(full)) continue;
      const info = await stat(full).catch(() => null);
      matches.push({ path: full, size_bytes: info?.isFile() ? info.size : null, modified: info ? info.mtime.toISOString() : null, directory: info?.isDirectory() ?? false });
    }
    return { ok: true, status: 'completed', data: { base, matches, truncated } };
  }

  async rootsList() {
    const roots = await Promise.all(Object.entries(this.deps.config.roots).map(async ([name, root]) => {
      const space = await statfs(root.path).catch(() => null);
      return { name, path: root.path, available: space !== null, free_bytes: space ? Number(space.bavail) * Number(space.bsize) : null,
        total_bytes: space ? Number(space.blocks) * Number(space.bsize) : null };
    }));
    return { ok: true, status: 'completed', data: { roots, usage: 'Write paths as NAME:/sub/path. Absolute Windows paths also work.',
      ...(roots.length ? {} : { note: 'No roots are configured. The Owner adds them in the pet console or executor/config.json.' }) },
      ...(roots.some(r => !r.available) ? { warnings: roots.filter(r => !r.available).map(r => `${r.name} is unreachable (${r.path}). Check the drive or network share.`) } : {}) };
  }

  // ---- network ----

  async httpLocal(input: { url: string; method?: 'GET' | 'POST'; json?: unknown; upload?: { path: string; field?: string; fields?: Record<string, string> };
    save_to?: string; overwrite?: boolean; timeout_ms?: number; max_bytes?: number }) {
    const url = new URL(input.url);
    if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password)
      throw new ExecutorError('NOT_LOCAL', 'Only http://127.0.0.1, http://localhost and http://[::1] are allowed.');
    const method = input.method ?? (input.json !== undefined || input.upload ? 'POST' : 'GET');
    let body: BodyInit | undefined; const headers: Record<string, string> = {};
    if (input.upload) {
      const path = this.paths.open(input.upload.path), form = new FormData();
      for (const [key, value] of Object.entries(input.upload.fields ?? {})) form.set(key, value);
      form.set(input.upload.field ?? 'file', new Blob([await readFile(path)]), basename(path));
      body = form;
    } else if (input.json !== undefined) { body = JSON.stringify(input.json); headers['content-type'] = 'application/json'; }
    const target = input.save_to ? this.paths.open(input.save_to) : null;
    if (target && existsSync(target) && !input.overwrite) throw new ExecutorError('EXISTS', `${target} already exists. Pass overwrite to replace it.`);
    // A redirect could point anywhere, so it is reported instead of followed.
    const response = await (this.deps.fetch ?? fetch)(url, { method, body, headers, redirect: 'manual', signal: AbortSignal.timeout(Math.min(input.timeout_ms ?? 60_000, 110_000)) });
    if (response.status >= 300 && response.status < 400)
      throw new ExecutorError('REDIRECT_BLOCKED', `The service redirected to ${response.headers.get('location') ?? 'another address'}; redirects are not followed.`);
    const type = response.headers.get('content-type') ?? '';
    if (target) {
      if (!response.ok || !response.body) throw new ExecutorError('HTTP_ERROR', `The service answered ${response.status}; nothing was saved.`);
      await pipeline(response.body as any, createWriteStream(target, { flags: input.overwrite ? 'w' : 'wx' }));
      return { ok: true, status: 'completed', data: { http_status: response.status, content_type: type, saved_to: target, size_bytes: (await stat(target)).size } };
    }
    const limit = Math.min(input.max_bytes ?? 65_536, 262_144);
    if (!/json|text|xml|javascript|html/i.test(type) && type)
      return { ok: response.ok, status: response.ok ? 'completed' : 'failed', data: { http_status: response.status, content_type: type, body: null, note: 'Binary response. Call again with save_to to store it.' } };
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.subarray(0, limit).toString('utf8');
    let parsed: unknown; if (/json/i.test(type) && bytes.length <= limit) { try { parsed = JSON.parse(text); } catch { /* returned as text */ } }
    return { ok: response.ok, status: response.ok ? 'completed' : 'failed',
      data: { http_status: response.status, content_type: type, ...(parsed !== undefined ? { json: parsed } : { body: text }), size_bytes: bytes.length, truncated: bytes.length > limit } };
  }

  async download(input: { url?: string; huggingface?: { repo: string; filename: string; revision?: string; use_token?: boolean };
    destination: string; overwrite?: boolean; sha256?: string }) {
    const hf = input.huggingface;
    const url = new URL(hf ? `https://huggingface.co/${hf.repo}/resolve/${encodeURIComponent(hf.revision ?? 'main')}/${hf.filename.split('/').map(encodeURIComponent).join('/')}` : input.url ?? '');
    if (url.protocol !== 'https:' || url.username || url.password) throw new ExecutorError('INVALID_INPUT', 'Only https:// downloads are supported. Use http_local for services on this computer.');
    let destination = this.paths.open(input.destination);
    if (existsSync(destination) && (await stat(destination)).isDirectory()) destination = join(destination, decodeURIComponent(basename(url.pathname)) || 'download');
    if (existsSync(destination) && !input.overwrite) throw new ExecutorError('EXISTS', `${destination} already exists. Pass overwrite to replace it.`);
    if (!existsSync(dirname(destination)) && !existsSync(parse(destination).root)) throw new ExecutorError('NOT_FOUND', `${parse(destination).root} is unreachable.`);
    const spec = { url: url.href, destination, overwrite: input.overwrite === true, sha256: input.sha256, ...(hf?.use_token ? { auth: 'huggingface' as const } : {}) };
    return this.started(this.launchJob('download', `下载 ${basename(destination)}`, spec));
  }

  async sysinfo(input: { sections?: Section[]; process_name?: string; port?: number }) {
    return { ok: true, status: 'completed', data: await sysinfo(input.sections?.length ? input.sections : SECTIONS.filter(s => s !== 'processes' && s !== 'ports' && s !== 'python'), input) };
  }
}
