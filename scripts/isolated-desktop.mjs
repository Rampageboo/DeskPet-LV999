import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// The tray-first desktop still uses its native app ID for window and settings
// ownership, even when the Notion service is a test fixture.
export async function isolatedDesktop(original) {
  let executable;
  if (original) executable=resolve(original);
  else {
    const target=resolve(process.env.LV999_QA_TARGET_DIR || 'apps/desktop/src-tauri/target/desktop-qa');
    const config={identifier:'com.rampageboo.lv999.qa-'+randomUUID()};
    execFileSync(process.execPath,['scripts/tauri.mjs','build','--no-bundle','--config',JSON.stringify(config)],{
      stdio:'inherit', windowsHide:true, env:{...process.env,CARGO_TARGET_DIR:target},
    });
    executable=join(target,'release/lv999-desktop.exe');
  }
  const id=(await readFile(executable)).toString('latin1').match(/com\.rampageboo\.lv999\.qa-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/)?.[0];
  if (!id) throw Error('A dedicated QA executable is required. Omit the executable to build one.');
  const profile=join(await realpath(process.env.LOCALAPPDATA),id);
  // Refuse an existing profile, even from a previous QA run.
  await mkdir(profile);
  await writeFile(join(profile,'desktop-settings.json'),'{"automatic_checks":false}');
  await writeFile(join(profile,'pet-options.json'),'{"compatibility":true,"shelfOnDemand":true,"chat":false}');
  return {executable, async dispose(){
    if(await realpath(profile)===profile) await rm(profile,{recursive:true,maxRetries:8,retryDelay:250});
  }};
}
