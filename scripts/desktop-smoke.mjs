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
  format:1, name:'QA PNG', width:160, height:150, animations:{idle:{frames:'idle',fps:12}}, lines:{greet:['Fixture']},
}));
for(const [index,pose] of ['idle','stretch','swish'].entries()) {
  await writeFile(join(idle,index+'.png'),await readFile(join('assets','companion',pose+'.png')));
}
const env = { ...process.env, LV999_SHELF_DATA_DIR: join(root, 'shelf'),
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
  await pet.getByRole('button', { name: '桌宠菜单' }).click();
  await pet.getByRole('button', { name: '控制台概览' }).click();
  for(let attempt=0;attempt<100 && !main;attempt++){
    main=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('tauri.localhost') && ['/', '/index.html'].includes(new URL(p.url()).pathname));
    if(!main)await wait(200);
  }
  assert.ok(main,'Pet menu did not create the console');
  watch(main);
  await main.getByRole('heading',{name:'概览',level:1}).waitFor();
  assert.equal(await main.title(), 'DeskPet LV999');
  const snapshot = await invoke(main, 'backend_snapshot');
  assert.equal(resolve(snapshot.settings.data_dir).toLowerCase(), resolve(profile).toLowerCase());
  assert.equal(snapshot.workspaces.length, 0);
  assert.equal(snapshot.backend.node, 'v26.13.1');
  assert.ok(snapshot.backend.executable.endsWith('runtime\\lv999-node.exe'));
  for (const key of ['webview', 'vault']) assert.equal(snapshot.diagnostics.find(d => d.key === key).status, 'pass');
  assert.equal((await invoke(main,'shelf_status')).state,'idle','Overview must not start an on-demand shelf');
  await main.getByText('运行中', { exact: true }).waitFor();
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
  await main.getByLabel('桌宠大小').selectOption('125');
  await pet.waitForFunction(() => document.querySelector('.pet-body-wrap')?.clientWidth === 188);
  assert.equal(JSON.parse(await readFile(join(profile,'pet-options.json'),'utf8')).scale, 125);
  await main.getByRole('switch', { name: /日常对话/ }).click();
  await main.getByRole('switch', { name: /使用兼容渲染/ }).click();
  await main.getByText(/轻量渲染中/).waitFor();
  assert.equal((await invoke(main,'pet_status')).lightweight,true);
  await main.getByRole('combobox', { name: '角色包' }).selectOption('fixture');
  await main.getByRole('heading',{name:'QA PNG'}).waitFor();
  assert.equal((await invoke(main,'pet_status')).lightweight,true);
  await main.getByRole('combobox', { name: '角色包' }).selectOption('');
  await main.getByRole('heading',{name:'内置小猫'}).waitFor();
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
  await main.getByRole('button', { name: '立即读取', exact: true }).first().click();
  await main.getByText('已更新', { exact: true }).waitFor();
  await go('文件架');
  await main.getByRole('tab', { name: '附近设备' }).click();
  assert.equal((await invoke(main,'shelf_status')).state,'ready');
  await main.keyboard.press('ArrowRight');
  assert.equal(await main.getByRole('tab', { name: '剪贴板' }).getAttribute('aria-selected'), 'true');
  await go('工作区');
  await main.getByRole('button', { name: 'Connect workspace', exact: true }).click();
  await main.getByRole('dialog', { name: 'Connect workspace' }).waitFor();
  assert.equal(await main.locator('input[name="connection_token"]').getAttribute('type'), 'password');
  for (const key of ['Tab', 'Shift+Tab']) for (let tab = 0; tab < 6; tab++) {
    await main.keyboard.press(key);
    assert.equal(await main.getByRole('dialog').evaluate(element => element.contains(document.activeElement)), true);
  }
  await main.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await main.getByRole('dialog').count(), 0);
  for (const name of ['项目路由','内容','AI 客户端','迁移','日志','设置','概览']) await go(name);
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
  console.log('PASS: isolated pet, settings, quick search, battery, shelf, Notion dialog, all 11 console pages, backend recovery, dark and compact layouts');
  console.log('Evidence: ' + evidence);
} catch (error) {
  console.error('QA pages:', browser?.contexts().flatMap(c => c.pages().map(p => p.url())), errors);
  if (main) await main.screenshot({ path: join(evidence,'qa-failure.png'), timeout:3000 }).catch(() => {});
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
