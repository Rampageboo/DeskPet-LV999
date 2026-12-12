// Rebuild the small native sprite set from the console's original vector artwork.
// Checked-in PNGs keep normal desktop builds independent of the browser toolchain.
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const dir = 'assets/companion';
await mkdir(dir, { recursive: true });
const compiled = await build({
  stdin: {
    contents: "import { renderToStaticMarkup } from 'react-dom/server'; import { Creature } from './apps/desktop/src/pet/Creature.tsx'; export const draw = mood => renderToStaticMarkup(<Creature mood={mood} still/>);",
    loader: 'tsx', resolveDir: process.cwd(),
  },
  jsx: 'automatic', bundle: true, write: false, platform: 'node', packages: 'external',
  format: 'cjs', loader: { '.css': 'empty' },
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(mod, mod.exports, createRequire(import.meta.url));
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 160, height: 150 }, deviceScaleFactor: 2 });
  for (const pose of ['idle','blink','stretch','swish','happy','sleepy','worried']) {
    const mood = ['blink','stretch','swish'].includes(pose) ? 'idle' : pose;
    const extra = {
      blink: '.cat-eye{transform:scaleY(.08)}',
      stretch: '.cat-body{transform:scale(1.009,.982)} .cat-tail{transform:rotate(7deg)}',
      swish: '.cat-body{transform:scale(1.014,.967)} .cat-tail{transform:rotate(13deg)}',
    }[pose] ?? '';
    await page.setContent('<style>body{margin:0;font-family:Segoe UI}.cat-eye{transform-origin:center 81px}.cat-body{transform-origin:80px 140px}.cat-tail{transform-origin:113px 126px}' + extra + '</style>' + mod.exports.draw(mood));
    await writeFile(join(dir, pose + '.png'), await page.screenshot({ omitBackground: true }));
  }
} finally {
  await browser.close();
}
