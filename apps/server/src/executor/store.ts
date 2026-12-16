// Executor state shared by every MCP session, job runner and the console: one SQLite file plus per-job logs.
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { executorDir } from './config.js';
import { redact } from './redact.js';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timeout' | 'interrupted';
export type JobKind = 'process' | 'copy' | 'download' | 'hash';
export const FINAL: JobStatus[] = ['completed', 'failed', 'cancelled', 'timeout', 'interrupted'];

export interface Job {
  id: string; kind: JobKind; name: string; spec: any; status: JobStatus;
  created: number; started: number | null; ended: number | null;
  exit_code: number | null; pid: number | null; heartbeat: number | null;
  stop_requested: boolean; progress: any; error: string | null;
}
export interface Approval {
  id: string; tool: string; summary: string; created: number; expires: number;
  status: 'pending' | 'approved' | 'denied' | 'expired'; result: any;
}

/** A live runner writes a heartbeat every two seconds. */
const RUNNER_SILENT_MS = 20_000;
const RUNNER_START_MS = 30_000;

const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

export class ExecutorStore {
  readonly directory: string;
  readonly db: DatabaseSync;
  constructor(readonly dataDir: string) {
    this.directory = executorDir(dataDir);
    mkdirSync(join(this.directory, 'jobs'), { recursive: true });
    mkdirSync(join(this.directory, 'audit'), { recursive: true });
    this.db = new DatabaseSync(join(this.directory, 'executor.db'));
    this.db.exec('PRAGMA busy_timeout=5000');
    this.useWal();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, spec TEXT NOT NULL,
        status TEXT NOT NULL, created INTEGER NOT NULL, started INTEGER, ended INTEGER, exit_code INTEGER, pid INTEGER,
        heartbeat INTEGER, stop_requested INTEGER NOT NULL DEFAULT 0, progress TEXT, error TEXT);
      CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created);
      CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, tool TEXT NOT NULL, summary TEXT NOT NULL,
        created INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL, result TEXT);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  }
  close() { this.db.close(); }

  /** SQLite does not wait on busy_timeout while switching a new file to WAL, so several first starts at once need a retry. */
  private useWal() {
    for (let attempt = 0; ; attempt++) {
      try { this.db.exec('PRAGMA journal_mode=WAL'); return; }
      catch (error) {
        if (attempt >= 100 || !/locked|busy/i.test(String(error))) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + Math.random() * 30);
      }
    }
  }

  logPath(jobId: string, stream: 'out' | 'err') { return join(this.directory, 'jobs', `${jobId}.${stream}.log`); }

  private row(row: any): Job {
    return { ...row, spec: JSON.parse(row.spec), progress: row.progress ? JSON.parse(row.progress) : null,
      stop_requested: Boolean(row.stop_requested) };
  }

  createJob(kind: JobKind, name: string, spec: unknown): Job {
    const jobId = id('job');
    this.db.prepare('INSERT INTO jobs (id,kind,name,spec,status,created) VALUES (?,?,?,?,?,?)')
      .run(jobId, kind, name.slice(0, 200), JSON.stringify(spec), 'queued', Date.now());
    return this.job(jobId)!;
  }

  /** Reading also settles jobs whose runner vanished (crash, reboot), so no caller sees a stale "running". */
  job(jobId: string): Job | null {
    const now = Date.now();
    this.db.prepare(`UPDATE jobs SET status='interrupted', ended=?, error='The runner stopped responding (crash, reboot or sign-out).'
      WHERE id=? AND status='running' AND heartbeat<?`).run(now, jobId, now - RUNNER_SILENT_MS);
    this.db.prepare(`UPDATE jobs SET status='failed', ended=?, error='The job runner did not start.'
      WHERE id=? AND status='queued' AND created<?`).run(now, jobId, now - RUNNER_START_MS);
    const row = this.db.prepare('SELECT * FROM jobs WHERE id=?').get(jobId);
    return row ? this.row(row) : null;
  }

  jobs(filter: { status?: JobStatus; name?: string; limit?: number } = {}): Job[] {
    const rows = this.db.prepare('SELECT id FROM jobs ORDER BY created DESC LIMIT 500').all() as { id: string }[];
    const out: Job[] = [];
    for (const { id: jobId } of rows) {
      const job = this.job(jobId)!;
      if (filter.status && job.status !== filter.status) continue;
      if (filter.name && !job.name.toLowerCase().includes(filter.name.toLowerCase())) continue;
      out.push(job);
      if (out.length >= (filter.limit ?? 50)) break;
    }
    return out;
  }

  /** Only the runner calls these. */
  claim(jobId: string, pid: number) {
    return this.db.prepare(`UPDATE jobs SET status='running', started=?, heartbeat=?, pid=? WHERE id=? AND status='queued'`)
      .run(Date.now(), Date.now(), pid, jobId).changes === 1;
  }
  beat(jobId: string, progress?: unknown, pid?: number) {
    // A runner that outlived a sleep/resume gap takes its job back from "interrupted".
    this.db.prepare(`UPDATE jobs SET heartbeat=?, progress=COALESCE(?,progress), pid=COALESCE(?,pid),
      status=CASE WHEN status='interrupted' THEN 'running' ELSE status END, ended=CASE WHEN status='interrupted' THEN NULL ELSE ended END,
      error=CASE WHEN status='interrupted' THEN NULL ELSE error END WHERE id=?`)
      .run(Date.now(), progress === undefined ? null : JSON.stringify(progress), pid ?? null, jobId);
    return Boolean((this.db.prepare('SELECT stop_requested FROM jobs WHERE id=?').get(jobId) as any)?.stop_requested);
  }
  finish(jobId: string, status: JobStatus, exitCode: number | null, error: string | null, progress?: unknown) {
    this.db.prepare('UPDATE jobs SET status=?, ended=?, exit_code=?, error=?, progress=COALESCE(?,progress) WHERE id=?')
      .run(status, Date.now(), exitCode, error, progress === undefined ? null : JSON.stringify(progress), jobId);
  }

  requestStop(jobId: string) {
    // A job nobody claimed yet has no runner to act on the flag.
    this.db.prepare(`UPDATE jobs SET status='cancelled', ended=? WHERE id=? AND status='queued'`).run(Date.now(), jobId);
    this.db.prepare('UPDATE jobs SET stop_requested=1 WHERE id=? AND status=?').run(jobId, 'running');
  }

  createApproval(tool: string, summary: string, timeoutMs: number): Approval {
    const approvalId = id('approval'), now = Date.now();
    this.db.prepare('INSERT INTO approvals (id,tool,summary,created,expires,status) VALUES (?,?,?,?,?,?)')
      .run(approvalId, tool, summary, now, now + timeoutMs, 'pending');
    return this.approval(approvalId)!;
  }
  approval(approvalId: string): Approval | null {
    // The session that asked may have exited while the dialog was open.
    this.db.prepare(`UPDATE approvals SET status='expired' WHERE id=? AND status='pending' AND expires<?`).run(approvalId, Date.now() - 5000);
    const row = this.db.prepare('SELECT * FROM approvals WHERE id=?').get(approvalId) as any;
    return row ? { ...row, result: row.result ? JSON.parse(row.result) : null } : null;
  }
  resolveApproval(approvalId: string, status: Approval['status'], result?: unknown) {
    return this.db.prepare(`UPDATE approvals SET status=?, result=? WHERE id=? AND status IN ('pending','approved')`)
      .run(status, result === undefined ? null : JSON.stringify(result), approvalId).changes === 1;
  }
  pendingApprovals(): Approval[] {
    const rows = this.db.prepare(`SELECT id FROM approvals WHERE status='pending' ORDER BY created DESC LIMIT 20`).all() as { id: string }[];
    return rows.map(r => this.approval(r.id)!).filter(a => a.status === 'pending');
  }

  setting(key: string) { return (this.db.prepare('SELECT value FROM settings WHERE key=?').get(key) as any)?.value as string | undefined; }
  setSetting(key: string, value: string) {
    this.db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }
  get halted() { return this.setting('halted') === '1'; }

  /** Stop every managed job, refuse pending confirmations and block new work until the Owner resumes. */
  stopAll() {
    this.setSetting('halted', '1');
    const now = Date.now();
    this.db.prepare(`UPDATE jobs SET status='cancelled', ended=? WHERE status='queued'`).run(now);
    const stopped = this.db.prepare(`UPDATE jobs SET stop_requested=1 WHERE status='running'`).run().changes;
    this.db.prepare(`UPDATE approvals SET status='denied' WHERE status='pending'`).run();
    return Number(stopped);
  }
  resume() { this.setSetting('halted', '0'); }

  audit(entry: { tool: string; params: unknown; status: string; duration_ms: number; job_id?: string; approval_id?: string; error?: string }) {
    const at = new Date();
    const line = JSON.stringify({ time: at.toISOString(), ...entry, params: redact(entry.params) });
    appendFileSync(join(this.directory, 'audit', `${at.toISOString().slice(0, 7)}.jsonl`), line + '\n');
  }
}
