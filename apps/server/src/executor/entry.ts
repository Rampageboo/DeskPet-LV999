// Process entry points of the local executor:
//   executor-mcp    stdio MCP server, one per client session
//   executor-spawn  starts a job runner and exits, so the runner is not a child of the MCP session
//   executor-job    the runner that supervises one job
//   executor        one-shot commands for the console and for manual use
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { prepareManagedMcp } from '../infra/managed-mcp.js';
import { WindowsVault } from '../infra/vault.js';
import { notifyPet, WindowsPopupApprover } from './approve.js';
import { executorDir, loadConfig, type ExecutorConfig } from './config.js';
import { Executor } from './executor.js';
import { createExecutorMcp } from './mcp.js';
import { runJob } from './runner.js';
import { ExecutorStore } from './store.js';

const SERVER_NAME = 'deskpet-executor';
export const HF_SECRET = 'executor/huggingface';

function launcher(dataDir: string) {
  const self = [process.argv[1], '--data-dir', dataDir];
  return (jobId: string) => {
    spawn(process.execPath, [self[0], 'executor-spawn', ...self.slice(1), jobId], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  };
}

export function createExecutor(dataDir: string) {
  const store = new ExecutorStore(dataDir);
  return new Executor({ store, config: loadConfig(dataDir), approver: new WindowsPopupApprover(), launch: launcher(dataDir) });
}

async function mcpCommand(dataDir: string) {
  // Installed builds use the managed launcher: its path survives app updates. A source checkout runs itself.
  try {
    const managed = await prepareManagedMcp(dataDir, dirname(fileURLToPath(import.meta.url)));
    return { command: managed.mcp_executable, args: [managed.mcp_entry, 'executor-mcp', '--data-dir', dataDir] };
  } catch { return { command: process.execPath, args: [process.argv[1], 'executor-mcp', '--data-dir', dataDir] }; }
}

/** Claude keeps its settings in different places depending on the build. The file the app already wrote is the
 * one it reads, so an existing file always wins over a guessed location. */
function claudeDesktopConfig() {
  const local = process.env.LOCALAPPDATA ?? '', name = 'claude_desktop_config.json';
  const children = (dir: string) => existsSync(dir) ? readdirSync(dir).map(child => join(dir, child)) : [];
  const homes = [
    // Current Windows builds: %LOCALAPPDATA%\Claude-Data\<profile>.
    ...children(join(local, 'Claude-Data')),
    // Store build: a private copy of %APPDATA% inside the package folder.
    ...children(join(local, 'Packages')).filter(dir => /[\\/]Claude_[^\\/]*$/i.test(dir)).map(dir => join(dir, 'LocalCache', 'Roaming', 'Claude')),
    join(process.env.APPDATA ?? '', 'Claude'),
  ];
  const existing = homes.find(home => existsSync(join(home, name)));
  return { path: join(existing ?? homes.at(-1)!, name), installed: existing !== undefined };
}

async function registration(dataDir: string) {
  const { path, installed } = claudeDesktopConfig(), expected = await mcpCommand(dataDir);
  const current = await readFile(path, 'utf8').then(JSON.parse, () => null);
  const entry = current?.mcpServers?.[SERVER_NAME];
  return { client: 'Claude Desktop', config_path: path, client_found: installed,
    registered: Boolean(entry) && entry.command === expected.command && JSON.stringify(entry.args) === JSON.stringify(expected.args),
    stale: Boolean(entry) && (entry.command !== expected.command || JSON.stringify(entry.args) !== JSON.stringify(expected.args)),
    snippet: { mcpServers: { [SERVER_NAME]: expected } } };
}

/** Adds or replaces only this server's entry; everything else in the client's file is kept, and a backup is written first. */
async function register(dataDir: string, remove: boolean) {
  const { path } = claudeDesktopConfig(), expected = await mcpCommand(dataDir);
  const raw = await readFile(path, 'utf8').catch(() => null);
  let config: any = {};
  if (raw !== null) {
    try { config = JSON.parse(raw); } catch { throw new Error('The Claude Desktop configuration file is not valid JSON; it was left untouched.'); }
    await copyFile(path, `${path}.deskpet-backup-${Date.now()}`);
  }
  config.mcpServers = { ...(config.mcpServers ?? {}) };
  if (remove) delete config.mcpServers[SERVER_NAME]; else config.mcpServers[SERVER_NAME] = expected;
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.deskpet-${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(config, null, 2));
  await rename(temporary, path);
  return registration(dataDir);
}

async function saveConfig(dataDir: string, change: (config: ExecutorConfig) => void) {
  const config = loadConfig(dataDir);
  change(config);
  // Replace in one step: an MCP session may read the file at any moment.
  const file = join(executorDir(dataDir), 'config.json'), temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(config, null, 2));
  await rename(temporary, file);
  return loadConfig(dataDir);
}

async function stdin() { let text = ''; for await (const chunk of process.stdin) text += chunk; return text.trim(); }

async function cli(dataDir: string, args: string[]) {
  const [command, ...rest] = args.filter(a => a !== '--data-dir' && a !== dataDir);
  const executor = createExecutor(dataDir), store = executor.store, vault = new WindowsVault();
  try {
    switch (command ?? 'status') {
      case 'status': return { machine_id: executor.machine, halted: store.halted, confirm_run: loadConfig(dataDir).confirm_run,
        jobs: (await executor.jobList({ limit: 30 })).data.jobs, pending_approvals: store.pendingApprovals().map(a => ({ id: a.id, tool: a.tool, summary: a.summary })),
        roots: (await executor.rootsList()).data.roots, allowed_executables: loadConfig(dataDir).allowed_executables };
      case 'stop-all': return { stopped: store.stopAll(), halted: true };
      case 'resume': store.resume(); return { halted: false };
      case 'stop': return executor.jobStop(rest[0] ?? '');
      case 'set-root': {
        const [name, path] = rest;
        return saveConfig(dataDir, config => { config.roots[(name ?? '').toUpperCase()] = { path: path ?? '' }; });
      }
      case 'remove-root': return saveConfig(dataDir, config => { delete config.roots[(rest[0] ?? '').toUpperCase()]; });
      case 'confirm-run': return saveConfig(dataDir, config => { config.confirm_run = rest[0] === 'on'; });
      // The token arrives on stdin so it never appears in a command line or in the process list.
      case 'set-token': { const token = await stdin(); if (!token) throw new Error('No token on stdin.'); await vault.write(HF_SECRET, token); return { stored: true }; }
      case 'clear-token': await vault.remove(HF_SECRET); return { stored: false };
      case 'token-status': return { stored: (await vault.read(HF_SECRET)) !== null };
      case 'registration': return registration(dataDir);
      case 'register': return register(dataDir, false);
      case 'unregister': return register(dataDir, true);
      default: throw new Error('Use status, stop-all, resume, stop <job>, set-root <NAME> <path>, remove-root <NAME>, confirm-run on|off, set-token, clear-token, token-status, registration, register or unregister.');
    }
  } finally { store.close(); }
}

export async function runExecutorEntry(mode: string, args: string[], dataDir: string) {
  if (mode === 'executor-mcp') {
    const executor = createExecutor(dataDir), server = createExecutorMcp(executor);
    await server.connect(new StdioServerTransport());
    process.stdin.once('end', () => { void server.close().finally(() => executor.store.close()); });
  } else if (mode === 'executor-spawn') {
    const jobId = args.at(-1)!;
    spawn(process.execPath, [process.argv[1], 'executor-job', '--data-dir', dataDir, jobId], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (mode === 'executor-job') {
    const store = new ExecutorStore(dataDir), vault = new WindowsVault();
    try {
      await runJob(store, args.at(-1)!, { secret: name => name === 'huggingface' ? vault.read(HF_SECRET) : Promise.resolve(null),
        notify: (text, tone) => void notifyPet(dataDir, text, tone) });
      // Let the pet notice leave before the process ends.
      await new Promise(r => setTimeout(r, 300));
    } finally { store.close(); }
  } else {
    try { console.log(JSON.stringify(await cli(dataDir, args))); }
    catch (caught) { console.log(JSON.stringify({ error: caught instanceof Error ? caught.message : 'Failed.' })); process.exitCode = 1; }
  }
}
