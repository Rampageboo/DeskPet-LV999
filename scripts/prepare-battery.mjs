// Builds the unmodified BatteryHub JSON reader from a pinned tag and stages it beside the bundled runtime.
// BatteryHub is GPL-3.0: it ships as a separate program with its license and exact source location.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = 'https://github.com/ferloom/Wireless-Device-Battery-Monitor';
const tag = 'v2.7';
const commit = 'fd6f057f49ccad6da761478d9e71db99850c791d';
const toolchain = '1.99';
const source = resolve('.tools/batteryhub');
const runtime = resolve('apps/desktop/src-tauri/runtime');
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit', windowsHide: true });
const read = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, windowsHide: true }).toString().trim();

// Network shares report a foreign owner; trust is passed per command, the user's git config is not changed.
const git = (...args) => ['-c', 'safe.directory=*', ...args];
if (!existsSync(`${source}/.git`)) run('git', ['clone', '--quiet', '--depth', '1', '--branch', tag, repo, source]);
else if (read('git', git('rev-parse', 'HEAD'), source) !== commit) {
  run('git', git('fetch', '--quiet', '--depth', '1', 'origin', 'tag', tag), source);
  run('git', git('checkout', '--quiet', tag), source);
}
const head = read('git', git('rev-parse', 'HEAD'), source);
if (head !== commit) throw new Error(`BatteryHub ${tag} resolved to ${head}, expected ${commit}. Review before changing the pin.`);

// The project requires a newer rustc than LV999 itself; use a side-by-side toolchain, never the user's default.
run('cargo', [`+${toolchain}`, 'build', '--release', '--locked', '--bin', 'batteryhub-json'], source);

mkdirSync(runtime, { recursive: true });
copyFileSync(`${source}/target/release/batteryhub-json.exe`, `${runtime}/batteryhub-json.exe`);
copyFileSync(`${source}/LICENSE`, `${runtime}/batteryhub-LICENSE.txt`);
writeFileSync(`${runtime}/batteryhub-NOTICE.txt`, [
  'batteryhub-json.exe is BatteryHub, unmodified, by ferloom and contributors.',
  'License: GNU General Public License v3.0 (see batteryhub-LICENSE.txt).',
  `Corresponding source: ${repo}/tree/${head} (tag ${tag}).`,
  'LV999 runs it as a separate program and reads its JSON output.',
  '',
].join('\n'));
console.log(`BatteryHub ${tag} (${head}) staged.`);
