// Read-only machine status. Every section is independent; one that cannot be read returns null with the reason.
import { execFile } from 'node:child_process';
import { cpus, freemem, hostname, release, totalmem, uptime } from 'node:os';
import { join } from 'node:path';

const POWERSHELL = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function exec(file: string, args: string[], timeout = 15000): Promise<string> {
  return new Promise((done, fail) => execFile(file, args, { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
    (error, stdout) => error ? fail(error) : done(stdout)));
}
const ps = (script: string) => exec(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
  `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);${script}`]);
const json = async (script: string) => { const out = (await ps(`${script} | ConvertTo-Json -Compress -Depth 4`)).trim(); return out ? [JSON.parse(out)].flat() : []; };
const num = (text: string) => { const n = Number(text); return Number.isFinite(n) ? n : null; };
const csv = (text: string) => text.trim().split(/\r?\n/).filter(Boolean).map(line => line.split(',').map(cell => cell.trim()));

export type Section = 'gpu' | 'cpu' | 'memory' | 'disks' | 'processes' | 'ports' | 'python';
export const SECTIONS: Section[] = ['gpu', 'cpu', 'memory', 'disks', 'processes', 'ports', 'python'];

async function gpu() {
  const fields = 'index,name,memory.total,memory.used,memory.free,temperature.gpu,utilization.gpu,power.draw';
  const rows = csv(await exec('nvidia-smi', [`--query-gpu=${fields}`, '--format=csv,noheader,nounits']));
  // Under WDDM the driver usually reports per-process memory as [N/A].
  const apps = csv(await exec('nvidia-smi', ['--query-compute-apps=pid,process_name,used_memory', '--format=csv,noheader,nounits']).catch(() => ''));
  return {
    gpus: rows.map(r => ({ index: num(r[0]), name: r[1], vram_total_mb: num(r[2]), vram_used_mb: num(r[3]), vram_free_mb: num(r[4]),
      temperature_c: num(r[5]), utilization_percent: num(r[6]), power_w: num(r[7]) })),
    // Only processes with a real figure are listed; under WDDM that is usually none, and forty nulls help nobody.
    processes: apps.map(r => ({ pid: num(r[0]), name: r[1], vram_mb: num(r[2]) })).filter(p => p.vram_mb !== null),
    process_vram_note: apps.some(r => num(r[2]) === null)
      ? `Windows (WDDM) does not report per-process memory; ${apps.filter(r => num(r[2]) === null).length} GPU processes are omitted.` : null,
  };
}

async function cpu() {
  const sample = () => cpus().map(c => ({ idle: c.times.idle, total: Object.values(c.times).reduce((a, b) => a + b, 0) }));
  const before = sample(); await new Promise(r => setTimeout(r, 250)); const after = sample();
  const idle = after.reduce((a, c, i) => a + c.idle - before[i].idle, 0), total = after.reduce((a, c, i) => a + c.total - before[i].total, 0);
  return { model: cpus()[0]?.model.trim() ?? null, logical_cores: cpus().length, utilization_percent: total ? Math.round((1 - idle / total) * 100) : null };
}

async function disks() {
  const rows = await json('Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,VolumeName,ProviderName,Size,FreeSpace');
  const kinds: Record<number, string> = { 2: 'removable', 3: 'fixed', 4: 'network', 5: 'optical' };
  return rows.map((d: any) => ({ drive: d.DeviceID, kind: kinds[d.DriveType] ?? 'other', label: d.VolumeName ?? null,
    network_path: d.ProviderName ?? null, total_bytes: d.Size ?? null, free_bytes: d.FreeSpace ?? null,
    // A mapped drive whose share is unreachable still appears, without a size.
    available: d.Size != null }));
}

async function processes(filter?: string) {
  const rows = csv((await exec('tasklist', ['/fo', 'csv', '/nh'])).replaceAll('"', ''));
  const all = rows.map(r => ({ name: r[0], pid: num(r[1]), memory_kb: num((r.slice(4).join('')).replace(/[^\d]/g, '')) }));
  const wanted = filter?.toLowerCase();
  const list = wanted ? all.filter(p => p.name.toLowerCase().includes(wanted)) : all;
  return { count: list.length, processes: list.slice(0, 200), truncated: list.length > 200 };
}

async function ports(port?: number) {
  const rows = await json(`Get-NetTCPConnection -State Listen${port ? ` -LocalPort ${Math.trunc(port)} -ErrorAction SilentlyContinue` : ''} | Select-Object LocalAddress,LocalPort,OwningProcess`);
  const names = new Map((await processes()).processes.map(p => [p.pid, p.name]));
  return rows.map((r: any) => ({ address: r.LocalAddress, port: r.LocalPort, pid: r.OwningProcess, process: names.get(r.OwningProcess) ?? null }))
    .sort((a: any, b: any) => a.port - b.port);
}

async function python() {
  const found = new Set<string>();
  for (const line of (await exec('py', ['-0p']).catch(() => '')).split(/\r?\n/)) { const m = /([A-Za-z]:\\.*python[^\\]*\.exe)/i.exec(line); if (m) found.add(m[1]); }
  for (const line of (await exec('where', ['python']).catch(() => '')).split(/\r?\n/)) if (/python\.exe$/i.test(line.trim()) && !/WindowsApps/i.test(line)) found.add(line.trim());
  const env = process.env.VIRTUAL_ENV ? [join(process.env.VIRTUAL_ENV, 'Scripts', 'python.exe')] : [];
  return Promise.all([...found, ...env].slice(0, 12).map(async path => ({ path,
    version: await exec(path, ['--version'], 5000).then(v => v.trim().replace(/^Python\s+/, ''), () => null) })));
}

export async function sysinfo(sections: Section[], options: { process_name?: string; port?: number } = {}) {
  const readers: Record<Section, () => Promise<unknown>> = {
    gpu, cpu, disks, python,
    memory: async () => ({ total_mb: Math.round(totalmem() / 1048576), free_mb: Math.round(freemem() / 1048576) }),
    processes: () => processes(options.process_name),
    ports: () => ports(options.port),
  };
  const out: Record<string, unknown> = { host: hostname(), os: `Windows ${release()}`, uptime_seconds: Math.round(uptime()) };
  await Promise.all(sections.map(async section => {
    try { out[section] = await readers[section](); }
    catch (caught) { out[section] = null; out[`${section}_error`] = caught instanceof Error ? caught.message.split('\n')[0].slice(0, 200) : 'Unavailable.'; }
  }));
  return out;
}
