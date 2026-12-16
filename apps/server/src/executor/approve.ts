// Confirmation on the computer being operated: a topmost Windows dialog with its own timeout, shown by the
// executor so it works while the pet is closed. The pet only adds a speech bubble through its local notice port.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import { executorDir } from './config.js';

export type Decision = 'approved' | 'denied' | 'timeout';
export interface Approver { confirm(title: string, lines: string[], timeoutMs: number): Promise<Decision> }

export class WindowsPopupApprover implements Approver {
  confirm(title: string, lines: string[], timeoutMs: number): Promise<Decision> {
    return new Promise(done => {
      const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      // Yes/No, warning icon, "No" preselected, system-modal and topmost. The text travels in the environment,
      // never in the command line, so nothing in it can be interpreted as script.
      const script = '$s=New-Object -ComObject WScript.Shell;exit $s.Popup($env:DESKPET_TEXT,[int]$env:DESKPET_SECONDS,$env:DESKPET_TITLE,0x4+0x30+0x100+0x1000+0x40000)';
      const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'ignore',
        env: { ...process.env, DESKPET_TEXT: lines.join('\n').slice(0, 900), DESKPET_TITLE: title.slice(0, 80),
          DESKPET_SECONDS: String(Math.ceil(timeoutMs / 1000)) } });
      const timer = setTimeout(() => child.kill(), timeoutMs + 5000);
      child.once('error', () => { clearTimeout(timer); done('denied'); });
      child.once('exit', code => { clearTimeout(timer); done(code === 6 ? 'approved' : code === 7 ? 'denied' : 'timeout'); });
    });
  }
}

/** Ask the running pet to show a bubble. Silent when the pet is closed. */
export function notifyPet(dataDir: string, text: string, tone: 'done' | 'failed' | 'ask'): Promise<void> {
  return new Promise(done => {
    readFile(join(executorDir(dataDir), 'host.json'), 'utf8').then(raw => {
      const { port, token } = JSON.parse(raw) as { port: number; token: string };
      const socket = connect({ host: '127.0.0.1', port }, () => socket.end(JSON.stringify({ token, text: text.slice(0, 120), tone }) + '\n'));
      socket.setTimeout(1500, () => socket.destroy());
      socket.once('error', () => done()); socket.once('close', () => done());
    }, () => done());
  });
}
