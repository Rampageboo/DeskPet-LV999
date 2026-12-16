import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { DomainError } from '../notion/adapter.js';

export interface Vault {
  read(workspaceId: string): Promise<string | null>;
  write(workspaceId: string, secret: string): Promise<void>;
  remove(workspaceId: string): Promise<void>;
  probe(): Promise<boolean>;
}
export class WindowsVault implements Vault {
  constructor(private script = join(dirname(fileURLToPath(import.meta.url)), 'credential-vault.ps1')) {}
  private target(key: string) {
    // One fixed entry: the Hugging Face token used by the local executor's downloads.
    if (key === 'executor/huggingface') return 'com.rampageboo.lv999/executor/68660000-0000-4000-8000-000000000001';
    if (key.startsWith('snapshot-key/')) return `com.rampageboo.lv999/snapshot-key/${z.uuid().parse(key.slice(13)).toLowerCase()}`;
    if (key.startsWith('oauth-client/')) return `com.rampageboo.lv999/oauth-client/${z.uuid().parse(key.slice(13)).toLowerCase()}`;
    return `com.rampageboo.lv999/notion/${z.uuid().parse(key).toLowerCase()}`;
  }
  private invoke(input: object, timeoutMs = 10000): Promise<{ok: boolean; secret?: string}> {
    return new Promise((resolve, reject) => {
      if (process.platform !== 'win32') return reject(new Error('WINDOWS_VAULT_REQUIRED'));
      const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP } });
      let output = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('VAULT_TIMEOUT')); }, timeoutMs);
      child.stdout.on('data', chunk => { output += chunk; if (output.length > 10000) child.kill(); });
      child.stderr.resume(); // Never include raw PowerShell errors or secrets in diagnostics.
      child.on('error', () => { clearTimeout(timer); reject(new Error('VAULT_UNAVAILABLE')); });
      child.on('close', code => {
        clearTimeout(timer);
        try { if (code !== 0) throw new Error(); resolve(JSON.parse(output)); }
        catch { reject(new Error('VAULT_UNAVAILABLE')); }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(input));
    });
  }
  async read(workspaceId: string) {
    const target = this.target(workspaceId);
    try {
      const response = await this.invoke({ operation: 'read', target });
      return response.ok ? response.secret ?? null : null;
    } catch { throw new DomainError('VAULT_UNAVAILABLE', 'Windows Credential Manager could not be read. Check this Windows user session before reauthorizing.'); }
  }
  async write(workspaceId: string, secret: string) {
    const target = this.target(workspaceId);
    try {
      const response = await this.invoke({ operation: 'write', target, secret });
      if (!response.ok) throw new Error('WRITE_FAILED');
    } catch { throw new DomainError('VAULT_UNAVAILABLE', 'The credential could not be saved to Windows Credential Manager.'); }
  }
  async remove(workspaceId: string) {
    const target = this.target(workspaceId);
    try {
      const response = await this.invoke({ operation: 'remove', target });
      if (!response.ok) throw new Error('REMOVE_FAILED');
    } catch { throw new DomainError('VAULT_UNAVAILABLE', 'The credential could not be restored in Windows Credential Manager.'); }
  }
  // Cold Windows runner evidence: CredRead probe succeeded directly, but isolated CLR startup hit 30 s.
  // This startup-only budget stays below native IPC's 60 s deadline; actual credential operations keep 10 s.
  async probe() { try { return (await this.invoke({ operation: 'probe' }, 45000)).ok; } catch { return false; } }
}
