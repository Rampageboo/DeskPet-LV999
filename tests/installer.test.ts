import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { APP_VERSION } from '../packages/contracts/src/index.js';
const config = JSON.parse(readFileSync('apps/desktop/src-tauri/tauri.conf.json', 'utf8'));
const template = readFileSync('apps/desktop/src-tauri/installer/template.nsi', 'utf8');
it('keeps legacy LV999 installation and registry identity separate from the new display name', () => {
  expect(config.productName).toBe('DeskPet LV999');
  // The executable is named after the Cargo binary, so the rename keeps existing shortcuts and autostart valid.
  expect(config.mainBinaryName).toBeUndefined();
  expect(config.identifier).toBe('com.rampageboo.lv999');
  expect(config.bundle.windows.nsis.template).toBe('installer/template.nsi');
  expect(template).toContain('Uninstall\\${BUNDLEID}');
  expect(template).toContain('!define MANUPRODUCTKEY "${MANUKEY}\\${BUNDLEID}"');
  expect(template).toContain('$LOCALAPPDATA\\${BUNDLEID}\\app');
  expect(template).not.toContain('$LOCALAPPDATA\\${PRODUCTNAME}');
  expect(template).not.toContain('EnumRegKey');
  expect(template).toContain('DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "${BUNDLEID}"');
});
it('never recursively deletes user data during uninstall and isolates shortcuts', () => {
  expect(/RmDir\s+\/r\b/i.test(template)).toBe(false);
  expect(template).not.toContain('DeleteAppDataCheckbox');
  expect(template).toContain('!macro RemoveDeskPetShortcut LINK');
  expect(template).toContain('IsShortcutTarget "${LINK}" "$INSTDIR\\${MAINBINARYNAME}.exe"');
});
it('creates plain DeskPet links and migrates owned shortcuts before skipping update-mode creation', () => {
  const links = template.split('\n').filter(line => line.trimStart().startsWith('CreateShortcut '));
  expect(links).toHaveLength(3);
  for (const link of links) expect(link).toContain('${PRODUCTNAME}.lnk"');
  expect(template).not.toContain('CreateShortcut "$DESKTOP\\${PRODUCTNAME} (Notion)');
  const migration = template.split('!macro RefreshDeskPetShortcut DIRECTORY')[1].split('!macroend')[0];
  expect(migration).toContain('IsShortcutTarget "${DIRECTORY}\\${PRODUCTNAME} (Notion).lnk"');
  expect(migration).toContain('${IfNot} ${FileExists} "${DIRECTORY}\\${PRODUCTNAME}.lnk"');
  expect(migration).toContain('Rename "${DIRECTORY}\\${PRODUCTNAME} (Notion).lnk" "${DIRECTORY}\\${PRODUCTNAME}.lnk"');
  for (const name of ['Desktop', 'StartMenu']) {
    const body = template.split('Function CreateOrUpdate' + name + 'Shortcut\n')[1].split('FunctionEnd')[0];
    expect(body.split('; Skip creating shortcut')[0]).toContain('!insertmacro RefreshDeskPetShortcut');
  }
});
it('packages the runtime and uses only the new signed updater channel', () => {
  expect(config.bundle.resources).toEqual({ 'runtime/': 'runtime/' });
  expect(config.plugins.updater.endpoints).toEqual(['https://github.com/Rampageboo/DeskPet-LV999/releases/latest/download/latest.json']);
  expect(Buffer.from(config.plugins.updater.pubkey, 'base64').toString()).toContain('minisign public key');
  expect(config.plugins.updater.requireSignedVersion).toBe(true);
  const root = JSON.parse(readFileSync('package.json', 'utf8'));
  expect(root.version).toBe(config.version);
  expect(APP_VERSION).toBe(config.version);
  expect(root.dependencies['@modelcontextprotocol/server']).toMatch(/^2\./);
  expect(root.dependencies).not.toHaveProperty('@modelcontextprotocol/sdk');
});
