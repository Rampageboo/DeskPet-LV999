// Rebuild the small native sprite set from the console's original vector artwork.
// Checked-in PNGs keep normal desktop builds independent of the browser toolchain.
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const dir = 'assets/companion';
await mkdir(dir, { recursive: true });
const compiled = await build({
  stdin: {
    contents: `
      import { renderToStaticMarkup } from 'react-dom/server';
      import { Creature } from './apps/desktop/src/pet/Creature.tsx';
      import { Mark } from './apps/desktop/src/pet/Reaction.tsx';
      export const draw = (mood,pet,pose) => renderToStaticMarkup(<Creature mood={mood} pet={pet} pose={pose} still/>);
      export const mark = reaction => renderToStaticMarkup(<Mark reaction={reaction}/>);
    `,
    loader: 'tsx', resolveDir: process.cwd(),
  },
  jsx: 'automatic', bundle: true, write: false, platform: 'node', packages: 'external',
  format: 'cjs', loader: { '.css': 'empty' },
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(mod, mod.exports, createRequire(import.meta.url));
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 160, height: 150 }, deviceScaleFactor: 4 });
  const catalog = JSON.parse(await readFile('apps/desktop/src/pet/builtins.json','utf8'));
  const { poses } = JSON.parse(await readFile('apps/desktop/src/pet/builtin-motion.json','utf8'));
  const css = (await readFile('apps/desktop/src/pet/creature.css','utf8')) + (await readFile('apps/desktop/src/pet/poses.css','utf8'));
  for (const { id } of catalog) {
    const folder = join(dir,id.slice(1));
    await mkdir(folder,{ recursive: true });
    for (const [pose, spec] of Object.entries(poses)) {
      if (spec.image) continue;
      const file = pose === 'sleep' ? 'sleepy' : pose;
      await page.setContent('<style>body{margin:0;font-family:Segoe UI}' + css + '</style>' + mod.exports.draw(spec.mood,id,pose));
      await writeFile(join(folder, file + '.png'), await page.screenshot({ omitBackground: true }));
    }
  }
  await page.setViewportSize({ width: 40, height: 40 });
  for (const reaction of ['hover', 'poke', 'happy']) {
    await page.setContent('<style>body{margin:0}svg{display:block;width:40px}</style>' + mod.exports.mark(reaction));
    await writeFile(join(dir, 'mark-' + reaction + '.png'), await page.screenshot({ omitBackground:true }));
  }
} finally {
  await browser.close();
}
