// Rebuild checked-in Windows resources using Edge. The notification area gets
// a separate small-size drawing so the eyes remain distinct at 16 logical pixels.
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
const out = 'apps/desktop/src-tauri/icons';
const paths = {
  home: 'M3 5Q3 3 5 3H19Q21 3 21 5V19Q21 21 19 21H5Q3 21 3 19ZM3 9H21M10 9V21',
  shelf: 'M3 8V6Q3 4 5 4H10L13 7H19Q21 7 21 9V18Q21 20 19 20H5Q3 20 3 18ZM3 11H21',
  battery: 'M2 8Q2 6 4 6H17Q19 6 19 8V16Q19 18 17 18H4Q2 18 2 16ZM22 10V14M6 10V14M10 10V14',
  eye: 'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12',
  pet: 'M3 12L3 4Q3 2 5 3L9 6Q12 5 15 6L19 3Q21 2 21 4V12Q22 21 12 21Q2 21 3 12ZM8 12V13M16 12V13M11 16Q12 17 13 16',
  strip: 'M3 5Q3 3 5 3H19Q21 3 21 5V16H3ZM3 20H21M7 12V10M12 12V7M17 12V9',
  settings: 'M3 7H6M12 7H21M3 17H12M18 17H21M12 7A3 3 0 1 1 6 7A3 3 0 1 1 12 7M18 17A3 3 0 1 1 12 17A3 3 0 1 1 18 17',
  exit: 'M12 2V11M6.5 5.5A9 9 0 1 0 17.5 5.5',
  check: 'M4 12L10 18L20 6',
  pin: 'M14 3L21 10M15 4L9 9L5 9L4 10L14 20L15 19V15L20 9M9 15L3 21',
  refresh: 'M20 9A8.5 8.5 0 1 0 20 16M20 3V9H14',
  locate: 'M20 12A8 8 0 1 1 4 12A8 8 0 1 1 20 12M12 1V6M12 18V23M1 12H6M18 12H23M13 12A1 1 0 1 1 11 12A1 1 0 1 1 13 12',
};
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage();
  const raster = async (source, size) => Buffer.from(await page.evaluate(async ([svg, n]) => {
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace(/width="\d+" height="\d+"/, 'width="' + n + '" height="' + n + '"'));
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = n;
    canvas.getContext('2d').drawImage(img, 0, 0, n, n);
    return canvas.toDataURL().split(',')[1];
  }, [source, size]), 'base64');
  const mark = await readFile('assets/companion/mark.svg', 'utf8');
  const tray = await readFile('assets/companion/tray.svg', 'utf8');
  await mkdir(out + '/menu', { recursive: true });
  await writeFile(out + '/tray.png', await raster(tray, 32));
  for (const [name, path] of Object.entries(paths)) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="' + path + '"/></svg>';
    await writeFile(out + '/menu/' + name + '.png', await raster(svg, 36));
  }
  const sizes = [16,20,24,32,40,48,64,96,128,256];
  const entries = Buffer.alloc(6 + sizes.length * 16);
  entries.writeUInt16LE(1,2);
  entries.writeUInt16LE(sizes.length,4);
  const chunks = [entries];
  let offset = entries.length;
  for (const [i,size] of sizes.entries()) {
    const bytes = await raster(size < 32 ? tray : mark, size);
    const p = 6 + i*16;
    entries[p] = entries[p+1] = size % 256;
    entries.writeUInt16LE(1,p+4);
    entries.writeUInt16LE(32,p+6);
    entries.writeUInt32LE(bytes.length,p+8);
    entries.writeUInt32LE(offset,p+12);
    chunks.push(bytes);
    offset += bytes.length;
    const name = {32:'32x32',128:'128x128',256:'128x128@2x'}[size];
    if (name) await writeFile(out + '/' + name + '.png',bytes);
  }
  await writeFile(out + '/icon.ico', Buffer.concat(chunks));
} finally { await browser.close(); }
