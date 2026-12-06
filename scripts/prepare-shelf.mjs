// Publishes the LocalShelf engine host (apps/shelf/LocalShelf.Host) as one self-contained exe beside the bundled runtime.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const project = resolve('apps/shelf/LocalShelf.Host/LocalShelf.Host.csproj');
const runtime = resolve('apps/desktop/src-tauri/runtime');
const out = mkdtempSync(join(tmpdir(), 'lv999-shelf-'));
try {
  execFileSync('dotnet', ['publish', project, '-c', 'Release', '-o', out, '--nologo'], { stdio: 'inherit', windowsHide: true });
  mkdirSync(runtime, { recursive: true });
  copyFileSync(join(out, 'lv999-shelf.exe'), join(runtime, 'lv999-shelf.exe'));
} finally {
  rmSync(out, { recursive: true, force: true });
}
console.log('LocalShelf host staged.');
