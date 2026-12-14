// Native QA, with a separate app identifier and file shelf. The debug port is scoped to this child.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright';

const qaId = 'com.rampageboo.lv999.qa-' + randomUUID();
const root = await mkdtemp(join(tmpdir(), 'lv999-desktop-qa-'));
const evidence = resolve(process.argv[2] ?? root);
const profile = join(await realpath(process.env.LOCALAPPDATA), qaId);
const target = resolve(process.env.LV999_QA_TARGET_DIR || 'apps/desktop/src-tauri/target/desktop-qa');
await mkdir(evidence, { recursive: true });
const config = { identifier: qaId };
// A dedicated Cargo target keeps the test identifier out of the release executable.
execFileSync(process.execPath, ['scripts/tauri.mjs', 'build', '--no-bundle', '--config', JSON.stringify(config)], {
  stdio: 'inherit', windowsHide: true, env: { ...process.env, CARGO_TARGET_DIR: target },
});
const executable = join(target, 'release/lv999-desktop.exe');
await mkdir(profile);
await writeFile(join(profile, 'desktop-settings.json'), '{"automatic_checks":false}');
// Start in compatibility mode so Playwright can exercise the actual menu. The
// lightweight Windows renderer must release this webview when enabled below.
await writeFile(join(profile,'pet-options.json'), JSON.stringify({ compatibility:true, shelfOnDemand:true }));
const idle = join(profile, 'pets', 'fixture', 'idle');
await mkdir(idle, { recursive:true });
await writeFile(join(profile,'pets','fixture','pack.json'), JSON.stringify({
  format:1, name:'QA PNG', width:160, height:150, animations:{
    idle:{frames:'idle',originalFrames:'old',fps:12}, sleep:{frames:'rest',originalFrames:'rest'},
    poke:{frames:'idle',originalFrames:'old',fps:12}
  }, transitions:{'idle>sleep':{frames:'idle',originalFrames:'old',fps:6}}, lines:{greet:['Fixture']},
}));
await mkdir(join(profile,'pets','fixture','rest'));
await mkdir(join(profile,'pets','fixture','old'));
await writeFile(join(profile,'pets','fixture','rest','01.png'),await readFile(join('assets','companion','sleepy.png')));
for(const [index,pose] of ['idle','stretch','swish'].entries()) {
  await writeFile(join(idle,index+'.png'),await readFile(join('assets','companion',pose+'.png')));
  await writeFile(join(profile,'pets','fixture','old',index+'.png'),await readFile(join('assets','companion','happy.png')));
}
const env = { ...process.env, LV999_SHELF_DATA_DIR: join(root, 'shelf'), LV999_NOTION_IDLE_SECS:'2',
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=19335 --remote-debugging-address=127.0.0.1' };
const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'Path';
env[pathKey] = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
delete env.NODE_OPTIONS; delete env.NODE_PATH;
const app = spawn(executable, [], { env, windowsHide: true, stdio: ['ignore','ignore','inherit'] });
let browser, main, pet;
const errors = [];
const invoke = (page, command) => page.evaluate(method => window.__TAURI_INTERNALS__.invoke(method), command);
try {
  for (let attempt = 0; attempt < 120 && !pet; attempt++) {
    if (app.exitCode !== null) throw new Error('Desktop process exited with code ' + app.exitCode);
    if (!browser) {
      try { browser = await chromium.connectOverCDP('http://127.0.0.1:19335', { timeout: 1500 }); }
      catch { await wait(250); continue; }
    }
    const pages = browser.contexts().flatMap(context => context.pages()).filter(p => p.url().includes('tauri.localhost'));
    main = pages.find(p => ['/', '/index.html'].includes(new URL(p.url()).pathname));
    pet = pages.find(p => new URL(p.url()).pathname === '/pet.html');
    if (!pet) await wait(250);
  }
  assert.ok(pet && !main, 'Console should not start alongside the pet');
  const watch = page => {
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (['error','warning'].includes(message.type())) errors.push(message.text()); });
  };
  watch(pet);
  const body = pet.getByRole('button', { name: '桌宠互动' });
  const menu = pet.getByRole('group', { name: '桌宠菜单' });
  await body.waitFor();
  await pet.locator('.creature').waitFor();
  await pet.locator('.pet-bubble').waitFor();
  const initialPet = await invoke(pet,'pet_status');
  assert.equal(initialPet.strip, false);
  assert.equal(initialPet.options.alwaysOnTop, false);
  assert.equal(initialPet.options.batteryAuto, false);
  assert.deepEqual(await invoke(pet,'battery_snapshot'), {pending:false}, 'No unsolicited USB or Bluetooth scan on launch');
  // Supply a known reading to this disposable profile even on a machine
  // with no wireless devices. No hardware write or new reader is involved.
  await pet.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
    event:'battery://update',payload:{devices:[{key:'fixture',name:'QA',kind:'mouse',percent:61,level:'',connected:true}]}
  }));
  const badge = pet.locator('.pet-badge');
  const mark = name => pet.locator('[data-reaction="' + name + '"]');
  await pet.mouse.move(2,2);
  assert.equal(await badge.count(),0);
  await body.hover();
  await mark('hover').waitFor();
  await badge.filter({hasText:'61%'}).waitFor();
  await badge.waitFor({state:'detached',timeout:4000});
  assert.deepEqual(await invoke(pet,'battery_snapshot'), {pending:false}, 'Hover must only use the cached reading');
  assert.equal(await menu.count(),0);
  await body.click();
  await mark('poke').waitFor();
  await wait(600);
  assert.equal(await menu.count(),0,'A single click must not open a delayed menu');
  await body.dblclick();
  await mark('happy').waitFor();
  assert.equal(await menu.count(),0);
  const bounds = await body.boundingBox();
  for (const u of [.32,.68,.32,.68]) {
    await pet.mouse.move(bounds.x + u * bounds.width, bounds.y + .50 * bounds.height, {steps:5});
  }
  await mark('petting').waitFor();
  await pet.locator('.pose-snuggle,.pose-nuzzle').first().waitFor();
  assert.equal(await menu.count(),0);
  await body.press('Shift+F10');
  await menu.waitFor();
  await pet.keyboard.press('Escape');
  await menu.waitFor({state:'detached'});
  await body.press('Space');
  await mark('poke').waitFor();
  await body.click({button:'right'});
  await menu.waitFor();
  console.log('PASS: hover, battery expiry, tap, double click, strokes, keyboard and right-click menu');
  await pet.getByRole('button', { name: '控制台概览' }).click();
  for(let attempt=0;attempt<100 && !main;attempt++){
    main=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('tauri.localhost') && ['/', '/index.html'].includes(new URL(p.url()).pathname));
    if(!main)await wait(200);
  }
  assert.ok(main,'Pet menu did not create the console');
  watch(main);
  await main.getByRole('heading',{name:'概览',level:1}).waitFor();
  assert.equal(await main.title(), 'DeskPet LV999');
  await main.getByRole('button',{name:'读取状态'}).waitFor();
  assert.equal(await readFile(join(profile,'registry.db')).then(()=>true,()=>false),false,'The overview must not start a fresh Notion backend');
  await main.getByRole('button',{name:'读取状态'}).click();
  await main.getByText(/上次读取于/).waitFor();
  const snapshot = await invoke(main, 'backend_snapshot');
  assert.equal(resolve(snapshot.settings.data_dir).toLowerCase(), resolve(profile).toLowerCase());
  assert.equal(snapshot.workspaces.length, 0);
  assert.equal(snapshot.backend.node, 'v26.13.1');
  assert.ok(snapshot.backend.executable.endsWith('runtime\\lv999-node.exe'));
  for (const key of ['webview', 'vault']) assert.equal(snapshot.diagnostics.find(d => d.key === key).status, 'pass');
  assert.equal((await invoke(main,'shelf_status')).state,'idle','Overview must not start an on-demand shelf');
  await main.getByText('桌面显示中').waitFor();
  const capture = name => main.screenshot({ path: join(evidence, name + '.png') });
  const go = async name => {
    const button = main.getByRole('navigation').getByRole('button', { name, exact: true });
    await button.click();
    await main.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
    assert.equal(await button.getAttribute('aria-current'), 'page');
    assert.equal(await main.locator('main').evaluate(el => el.scrollWidth > el.clientWidth + 1), false, name + ' overflows');
  };
  await main.emulateMedia({ colorScheme: 'light' });
  await capture('dashboard');
  await main.getByRole('button', { name: '管理桌宠' }).click();
  // The desktop remains visible but a local-only page should release Node.
  for(let i=0;i<45;i++){
    try { process.kill(snapshot.backend.pid,0); } catch { break; }
    await wait(200);
  }
  assert.throws(()=>process.kill(snapshot.backend.pid,0),{code:'ESRCH'},'Notion backend did not idle on a local page');
  const zoom = main.getByRole('slider',{name:'桌宠大小'});
  await zoom.fill('125');
  await pet.waitForFunction(() => document.querySelector('.pet-body-wrap')?.clientWidth === 188);
  assert.equal(JSON.parse(await readFile(join(profile,'pet-options.json'),'utf8')).scale, 125);
  const track = await zoom.boundingBox();
  assert.ok(track);
  await main.mouse.move(track.x+track.width*.22,track.y+track.height/2);
  await main.mouse.down();
  await main.mouse.move(track.x+track.width*.7,track.y+track.height/2,{steps:6});
  await pet.waitForFunction(() => document.querySelector('.pet-body-wrap')?.clientWidth >= 350);
  assert.equal(JSON.parse(await readFile(join(profile,'pet-options.json'),'utf8')).scale,125);
  await main.mouse.up();
  await main.waitForFunction(async () => (await window.__TAURI_INTERNALS__.invoke('pet_status')).options.scale >= 250);
  await main.getByRole('button',{name:'100%',exact:true}).click();
  await pet.waitForFunction(() => document.querySelector('.pet-body-wrap')?.clientWidth === 150);
  const pin = main.getByRole('switch', {name:/桌宠置顶/});
  await pin.click();
  await main.waitForFunction(async () => (await window.__TAURI_INTERNALS__.invoke('pet_status')).options.alwaysOnTop);
  assert.equal(JSON.parse(await readFile(join(profile,'pet-options.json'),'utf8')).alwaysOnTop, true);
  await main.getByRole('switch', { name: /日常对话/ }).click();
  await main.getByRole('switch', { name: /使用兼容渲染/ }).click();
  await main.getByText(/轻量渲染中/).waitFor();
  assert.equal((await invoke(main,'pet_status')).lightweight,true);
  assert.equal(await pin.isChecked(),true);
  await pin.click();
  await main.waitForFunction(async () => !(await window.__TAURI_INTERNALS__.invoke('pet_status')).options.alwaysOnTop);
  await main.getByRole('button',{name:'打开桌宠图鉴'}).click();
  await main.getByRole('heading',{name:'桌宠图鉴',level:1}).waitFor();
  await main.getByRole('button',{name:'预览 QA PNG'}).waitFor();
  assert.equal(await main.locator('.library-tile').count(),7);
  await main.getByRole('button',{name:'预览 枫糖小狐'}).click();
  const preview=main.getByRole('dialog',{name:'枫糖小狐'});
  await preview.getByRole('button',{name:'悬停'}).click();
  await preview.locator('.pose-peek').waitFor();
  await preview.getByRole('button',{name:'抚摸'}).click();
  await preview.locator('.pose-snuggle,.pose-nuzzle').first().waitFor();
  await preview.getByRole('button',{name:'睡觉'}).click();
  await preview.locator('.mood-sleepy').waitFor();
  await preview.getByRole('button',{name:'醒来'}).click();
  await preview.locator('.pose-idle').waitFor();
  await preview.getByRole('button',{name:'拖起'}).click();
  await preview.locator('.pose-held').waitFor();
  await preview.getByRole('button',{name:'落地'}).click();
  await preview.getByRole('button',{name:'待机',pressed:true}).waitFor();
  assert.equal((await invoke(main,'pet_status')).look.id,'');
  await preview.getByRole('button',{name:'换上 枫糖小狐'}).click();
  await main.getByRole('button',{name:'使用中 枫糖小狐'}).waitFor();
  assert.equal(JSON.parse(await readFile(join(profile,'pet-look.json'),'utf8')).pack,'@fox');
  assert.equal((await invoke(main,'pet_status')).lightweight,true);
  const like=main.getByRole('button',{name:'收藏 枫糖小狐'});
  await like.click();
  await main.getByRole('group',{name:'图鉴分类'}).getByRole('button',{name:/收藏/}).click();
  assert.equal(await main.locator('.library-tile').count(),1);
  await main.getByRole('group',{name:'图鉴分类'}).getByRole('button',{name:/内置/}).click();
  await capture('library');
  await main.emulateMedia({colorScheme:'dark'});
  await capture('library-dark');
  await main.emulateMedia({colorScheme:'light'});
  await main.getByRole('group',{name:'图鉴分类'}).getByRole('button',{name:/全部/}).click();
  const search=main.getByRole('searchbox',{name:'搜索桌宠'});
  await search.fill('fixture');
  assert.equal(await main.locator('.library-tile').count(),1);
  await main.locator('.library-tile img').evaluate(img=>img.decode());
  await main.getByRole('button',{name:'预览 QA PNG'}).click();
  const localPreview = main.getByRole('dialog',{name:'QA PNG'});
  await localPreview.locator('img.sprite').waitFor();
  const initial = await localPreview.locator('.pet-art').boundingBox();
  await localPreview.getByRole('button',{name:'放大预览'}).click();
  assert.ok((await localPreview.locator('.pet-art').boundingBox()).height > initial.height);
  await localPreview.getByRole('button',{name:'缩小预览'}).click();
  assert.ok(await localPreview.getByRole('button',{name:'拖起'}).isDisabled());
  await localPreview.getByRole('button',{name:'睡觉'}).click();
  await wait(750); // 3 frames at 6 fps, plus return to the start of idle.
  const stillUrl = await localPreview.locator('img.sprite').getAttribute('src');
  assert.match(stillUrl, /\/sample\/[a-f0-9]+-\d+$/);
  await wait(240);
  assert.equal(await localPreview.locator('img.sprite').getAttribute('src'), stillUrl);
  await localPreview.getByRole('button',{name:'醒来'}).click();
  await localPreview.getByRole('button',{name:'轻触'}).click();
  await localPreview.getByRole('button',{name:'待机',pressed:true}).waitFor();
  await main.keyboard.press('Escape');
  await localPreview.waitFor({state:'hidden'});
  assert.equal((await invoke(main,'pet_status')).look.id,'@fox');
  await main.getByRole('button',{name:'换上 QA PNG'}).click();
  await main.getByRole('button',{name:'使用中 QA PNG'}).waitFor();
  assert.equal((await invoke(main,'pet_status')).lightweight,true);
  await go('设置');
  await main.getByRole('button',{name:'400%',exact:true}).click();
  await main.waitForFunction(async () => (await window.__TAURI_INTERNALS__.invoke('pet_status')).options.scale === 400);
  await main.getByRole('button',{name:'原版光照',exact:true}).click();
  await main.getByRole('button',{name:'原版光照',pressed:true}).waitFor();
  assert.ok((await invoke(main,'pet_status')).look.frame.includes('/old/'));
  await go('桌宠');
  await zoom.waitFor();
  assert.equal(await zoom.inputValue(),'400');
  await main.getByRole('button',{name:'卡通高清'}).click();
  await main.getByRole('button',{name:'卡通高清',pressed:true}).waitFor();
  assert.ok((await invoke(main,'pet_status')).look.frame.includes('/idle/'));
  await main.getByRole('button',{name:'200%',exact:true}).click();
  await main.waitForFunction(async () => (await window.__TAURI_INTERNALS__.invoke('pet_status')).options.scale === 200);
  await capture('zoom');
  await go('桌宠图鉴');
  await main.getByRole('button',{name:'换上 内置小猫'}).click();
  await main.getByRole('button',{name:'使用中 内置小猫'}).waitFor();
  await go('桌宠');
  await main.getByRole('button', { name: '隐藏桌宠' }).click();
  await main.getByText('已隐藏', { exact: true }).waitFor();
  await main.getByRole('button', { name: '找回桌宠' }).click();
  await main.getByText('桌面显示中').waitFor();
  assert.equal((await invoke(main,'pet_status')).options.chat, false);
  await main.emulateMedia({ colorScheme: 'dark' });
  await capture('pet-settings-dark');
  await main.emulateMedia({ colorScheme: 'light' });
  await main.keyboard.press('Control+k');
  await main.getByRole('combobox', { name: '搜索功能' }).fill('电量');
  await main.keyboard.press('Enter');
  await main.getByRole('heading', { level: 1, name: '设备电量' }).waitFor();
  await main.getByRole('button', { name: '需要充电', exact: true }).click();
  assert.deepEqual(await invoke(main,'battery_snapshot'), {pending:false}, 'No scan before a deliberate read');
  const auto = main.getByRole('switch', {name:/使用电脑时自动读取/});
  assert.equal(await auto.isChecked(), false);
  await capture('battery-demand');
  await main.getByRole('button', { name: '立即读取', exact: true }).first().click({timeout:60000});
  await main.getByText('已更新', { exact: true }).waitFor({timeout:60000});
  await auto.click();
  await main.waitForFunction(async () => (await window.__TAURI_INTERNALS__.invoke('pet_status')).options.batteryAuto);
  await auto.click();
  await main.waitForFunction(async () => !(await window.__TAURI_INTERNALS__.invoke('pet_status')).options.batteryAuto);
  assert.equal(JSON.parse(await readFile(join(profile,'pet-options.json'),'utf8')).batteryAuto,false);
  console.log('PASS: demand-only launch, cached hover, manual refresh and automatic-reading preference');
  await go('文件架');
  await main.getByRole('tab', { name: '附近设备' }).click();
  assert.equal((await invoke(main,'shelf_status')).state,'ready');
  await main.keyboard.press('ArrowRight');
  assert.equal(await main.getByRole('tab', { name: '剪贴板' }).getAttribute('aria-selected'), 'true');
  await go('工作区');
  await main.getByRole('button', { name: '使用令牌连接', exact: true }).click();
  await main.getByRole('dialog', { name: '使用令牌连接' }).waitFor();
  assert.equal(await main.locator('input[name="connection_token"]').getAttribute('type'), 'password');
  for (const key of ['Tab', 'Shift+Tab']) for (let tab = 0; tab < 6; tab++) {
    await main.keyboard.press(key);
    assert.equal(await main.getByRole('dialog').evaluate(element => element.contains(document.activeElement)), true);
  }
  await main.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal(await main.getByRole('dialog').count(), 0);
  assert.equal(await main.getByRole('navigation').getByRole('button',{name:'迁移',exact:true}).count(),0);
  for (const name of ['项目路由','内容','AI 客户端','日志','设置','概览']) await go(name);
  const cdp = await main.context().newCDPSession(main);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 760, height: 600, deviceScaleFactor: 1, mobile: false });
  await capture('dashboard-compact');
  assert.equal(await main.locator('main').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await go('日志');
  const current = await invoke(main, 'backend_snapshot');
  process.kill(current.backend.pid);
  await main.getByRole('button', { name: '刷新', exact: true }).click();
  await main.waitForFunction(async old => (await window.__TAURI_INTERNALS__.invoke('backend_snapshot')).backend.pid !== old, current.backend.pid);
  await main.locator('.snapshot-time').waitFor();
  assert.equal(await main.locator('vite-error-overlay').count(), 0);
  assert.deepEqual(errors, [], 'Unexpected frontend console errors');
  console.log('PASS: live zoom, size persistence, lighting, enlarged preview, library, favorites, native switching, settings, search, battery, shelf, on-demand Notion, all 11 console pages, backend recovery, dark and compact layouts');
  console.log('Evidence: ' + evidence);
} catch (error) {
  console.error('QA pages:', browser?.contexts().flatMap(c => c.pages().map(p => p.url())), errors);
  if (main) await main.screenshot({ path: join(evidence,'qa-failure.png'), timeout:3000 }).catch(() => {});
  else if (pet) await pet.screenshot({ path: join(evidence,'pet-failure.png'), timeout:3000 }).catch(() => {});
  throw error;
} finally {
  if (main && !main.isClosed() && (await invoke(main,'backend_snapshot').catch(() => null))?.settings?.data_dir?.endsWith(qaId)) {
    await invoke(main, 'quit_app').catch(() => {});
    for (let i = 0; app.exitCode === null && i < 40; i++) await wait(100);
  }
  await browser?.close().catch(() => {});
  if (app.exitCode === null) app.kill();
  // Only clean up the fresh QA directories. Keep screenshots, including failure evidence.
  for (const dir of [profile, join(root, 'shelf')]) {
    if ((await realpath(dir).catch(() => null)) === dir) {
      await rm(dir, { recursive: true, maxRetries: 6, retryDelay: 250 })
        .catch(error => console.warn('Could not clean up QA data:', error.message));
    }
  }
}
