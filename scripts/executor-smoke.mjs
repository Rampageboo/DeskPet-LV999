// End-to-end check of the built executor: a real stdio MCP session starts a job through the detached runner,
// the session is closed, and a second session still finds the job running, reads its log and stops it.
// Run after `node scripts/build-server.mjs`.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const entry = resolve('dist/server/backend.mjs'), data = mkdtempSync(join(tmpdir(), 'deskpet-exec-smoke-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function session() {
  const client = new Client({ name: 'executor-smoke', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry, 'executor-mcp', '--data-dir', data] }));
  const call = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  return { client, call };
}
const check = (condition, message) => { if (!condition) throw new Error(message); console.log(`ok  ${message}`); };

// The console starts several commands at once; on a fresh profile they all create the same files.
async function firstRun() {
  const profile = mkdtempSync(join(tmpdir(), 'deskpet-exec-first-'));
  try {
    const exits = await Promise.all(Array.from({ length: 6 }, () => new Promise(done =>
      spawn(process.execPath, [entry, 'executor', '--data-dir', profile, 'status'], { stdio: 'ignore', windowsHide: true }).on('close', done))));
    return exits.every(code => code === 0);
  } finally { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

let failed = false;
try {
  let clean = true;
  for (let round = 0; round < 5; round++) clean = await firstRun() && clean;
  check(clean, 'simultaneous first starts on a fresh profile all succeed');
  const first = await session();
  check((await first.client.listTools()).tools.length === 15, 'the session lists 15 tools');
  const quick = await first.call('run', { runtime: 'powershell', command: "Write-Output '中文 ok'" });
  check(quick.ok && quick.data.stdout.trim() === '中文 ok', 'run returns UTF-8 output');
  const info = await first.call('sysinfo', { sections: ['memory', 'disks'] });
  check(info.ok && info.data.memory.total_mb > 0 && Array.isArray(info.data.disks), 'sysinfo reads memory and disks');
  const started = await first.call('job_start', { runtime: 'powershell', name: 'smoke loop', command: '1..600 | % { "tick $_"; Start-Sleep -Milliseconds 200 }' });
  check(started.ok && started.job_id, 'job_start returns a job id at once');
  await sleep(2500);
  await first.client.close();
  await sleep(2500);

  const second = await session();
  const status = await second.call('job_status', { job_id: started.job_id });
  check(status.status === 'running', 'the job is still running after its session closed');
  const before = await second.call('job_tail', { job_id: started.job_id, offset: 0 });
  await sleep(1500);
  const after = await second.call('job_tail', { job_id: started.job_id, offset: before.data.next_offset });
  check(after.data.text.length > 0 && after.data.offset === before.data.next_offset, 'a new session continues the log from an offset');
  const stopped = await second.call('job_stop', { job_id: started.job_id });
  check(stopped.status === 'cancelled', 'job_stop ends the process tree');
  const listed = await second.call('job_list', {});
  check(listed.data.jobs.some(job => job.job_id === started.job_id && job.status === 'cancelled'), 'job_list shows the earlier job');
  await second.client.close();
} catch (error) { failed = true; console.error(`FAILED  ${error.message}`); }
await sleep(500);
rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
process.exit(failed ? 1 : 0);
