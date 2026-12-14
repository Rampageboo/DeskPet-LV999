import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { parse } from 'smol-toml';
import { ClientManager, claudeHealthPassed } from '../apps/server/src/management/clients.js';
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach(folder => rmSync(folder, { recursive: true, force: true })));
function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'lv999-client-unit-')); folders.push(base); mkdirSync(join(base, 'codex'));
  const manager = new ClientManager(join(base, 'data'), { home: base, codexHome: join(base, 'codex'), claudeConfig: join(base, '.claude.json'),
    executable: join(base, 'runtime', 'node.exe'), entry: join(base, 'runtime', 'backend.mjs'), path: join(base, 'no-cli') });
  return { base, manager };
}
it('generates parseable credential-free configurations with startup-bound roles and explicit chat access', () => {
  const f = fixture(), id = randomUUID();
  const claude = f.manager.generate({ client: 'claude', read_workspace_ids: [id] }).data!;
  expect(JSON.parse(claude.text).mcpServers.lv999.args).toContain('claude'); expect(JSON.parse(claude.text).mcpServers.lv999.args).toContain(id);
  const codex = f.manager.generate({ client: 'codex' }).data!;
  expect((parse(codex.text).mcp_servers as any).lv999.args).toContain('codex');
  expect(codex.text).not.toContain('token'); expect(codex.text).not.toContain('chat-workspace');
  expect(codex.text).toContain('--read-scoped');expect(codex.read_workspace_ids).toEqual([]);
  const reader=JSON.parse(f.manager.generate({client:'claude',read_workspace_ids:[id]}).data!.text);expect(reader.mcpServers.lv999.args).toContain('--read-workspace');
  expect(f.manager.generate({client:'claude',write_workspace_ids:[id]}).code).toBe('INVALID_INPUT');
  const scoped=JSON.parse(f.manager.generate({client:'claude',read_workspace_ids:[id],write_workspace_ids:[id]}).data!.text);
  expect(scoped.mcpServers.lv999.args).toContain('--write-workspace');expect(codex.write_workspace_ids).toEqual([]);
});
it('generates a board-only profile with project grants and no broad content scopes',()=>{
 const f=fixture(),id=randomUUID(),profile=f.manager.generate({client:'claude',boards_only:true,board_project_keys:['P'],read_workspace_ids:[id],write_workspace_ids:[id]}).data!,entry=JSON.parse(profile.text).mcpServers.lv999;
 expect(entry.args).toContain('--boards-only');expect(entry.args).toContain('--board-project');expect(entry.args).toContain('P');expect(entry.args).not.toContain('--write-workspace');expect(entry.args).not.toContain('--read-workspace');expect(entry.args).not.toContain('--chat-workspace');expect(profile.text).not.toContain(id);
});
it('detection returns only owned-entry status and preserves unrelated private configuration', async () => {
  const f = fixture(), privateValue = randomUUID();
  const source = JSON.stringify({ mcpServers: { other: { env: { PRIVATE_VALUE: privateValue } }, lv999: JSON.parse(f.manager.generate({ client: 'claude' }).data!.text).mcpServers.lv999 }, unrelated: privateValue });
  writeFileSync(join(f.base, '.claude.json'), source);
  writeFileSync(join(f.base, 'codex', 'config.toml'), f.manager.generate({ client: 'codex' }).data!.text + '\n# preserved comment\n');
  const response = await f.manager.detect();
  expect(response.data!.every(client => client.config_state === 'Matching')).toBe(true);
  expect(JSON.stringify(response)).not.toContain(privateValue); expect(readFileSync(join(f.base, '.claude.json'), 'utf8')).toBe(source);
  expect(response.data!.every(client => client.status === 'Not installed')).toBe(true);
});
it('applies only the reviewed client entry, retains unrelated settings and keeps a byte-exact backup',async()=>{
  const f=fixture(),codexPath=join(f.base,'codex','config.toml'),source='# private comment\nmodel="local-model"\n[mcp_servers.other]\ncommand="other"\n';
  writeFileSync(codexPath,source);const preview=await f.manager.previewApply({client:'codex'});expect(preview.ok).toBe(true);
  const applied=await f.manager.apply({plan_id:preview.data!.plan_id});expect(applied.ok).toBe(true);expect(readFileSync(applied.data!.backup_path!,'utf8')).toBe(source);
  expect(readFileSync(codexPath,'utf8')).toContain(source);expect((parse(readFileSync(codexPath,'utf8')).mcp_servers as any).other.command).toBe('other');
  expect((await f.manager.apply({plan_id:preview.data!.plan_id})).ok).toBe(false);
});
it('rejects a changed config and malformed/inline TOML rather than replacing unrelated contents',async()=>{
  const f=fixture(),path=join(f.base,'codex','config.toml');writeFileSync(path,'model="before"\n');
  const preview=(await f.manager.previewApply({client:'codex'})).data!;writeFileSync(path,'model="after"\n');
  expect((await f.manager.apply({plan_id:preview.plan_id})).ok).toBe(false);expect(readFileSync(path,'utf8')).toBe('model="after"\n');
  writeFileSync(path,'mcp_servers={lv999={command="inline"}}\n');expect((await f.manager.previewApply({client:'codex'})).ok).toBe(false);
});
it('applies a Claude entry without returning private settings in the preview',async()=>{
  const f=fixture(),path=join(f.base,'.claude.json'),privateValue=randomUUID();writeFileSync(path,JSON.stringify({privateValue,mcpServers:{other:{command:'other'}}}));
  const preview=await f.manager.previewApply({client:'claude'});expect(JSON.stringify(preview)).not.toContain(privateValue);
  expect((await f.manager.apply({plan_id:preview.data!.plan_id})).ok).toBe(true);expect(JSON.parse(readFileSync(path,'utf8'))).toMatchObject({privateValue,mcpServers:{other:{command:'other'},lv999:{type:'stdio'}}});
});
it('malformed and mismatched configurations never become Connected', async () => {
  const f = fixture(); writeFileSync(join(f.base, '.claude.json'), '{malformed'); writeFileSync(join(f.base, 'codex', 'config.toml'), '[mcp_servers.lv999]\ncommand="unrelated"\nargs=[]\n');
  const response = await f.manager.detect();
  expect(response.data!.find(c => c.id === 'claude')!.config_state).toBe('Invalid');
  expect(response.data!.find(c => c.id === 'codex')!.config_state).toBe('Different');
  expect(response.data!.every(c => c.handshake === null)).toBe(true);
});
it('reports missing native clients without inventing a handshake', async () => {
  const f = fixture(); const response = await f.manager.test({ client: 'codex', kind: 'native' });
  expect(response.code).toBe('HANDSHAKE_FAILED'); expect(response.data?.handshake?.ok).toBe(false);
});
it('does not mistake a remote/disabled entry for the generated local stdio profile', async () => {
  const f = fixture();
  const entry = JSON.parse(f.manager.generate({ client: 'claude' }).data!.text).mcpServers.lv999;
  writeFileSync(join(f.base, '.claude.json'), JSON.stringify({ mcpServers: { lv999: { ...entry, type: 'http', url: 'https://example.invalid/mcp' } } }));
  expect((await f.manager.detect()).data!.find(c => c.id === 'claude')!.config_state).toBe('Different');
});
it('recognizes the effective scopes without returning unrecognized arguments or stale grants',async()=>{
  const f=fixture(), id=randomUUID(), unknown=randomUUID(), file=join(f.base,'.claude.json');
  const entry=JSON.parse(f.manager.generate({client:'claude',read_workspace_ids:[id],write_workspace_ids:[id],board_project_keys:['ART']}).data!.text).mcpServers.lv999;
  writeFileSync(file,JSON.stringify({mcpServers:{lv999:entry}}));
  const detect=async()=>(await f.manager.detect()).data!.find(c=>c.id==='claude')!;
  expect((await detect()).configured_permissions).toEqual({boards_only:false,board_project_keys:['ART'],read_workspace_ids:[id],write_workspace_ids:[id]});
  for(const args of [entry.args.filter((a:string)=>a!=='--read-scoped'),entry.args.slice(0,-1),[...entry.args,'--unknown',unknown]]){
    writeFileSync(file,JSON.stringify({mcpServers:{lv999:{...entry,args}}}));
    const state=await detect();
    expect(state.config_state).toBe('Different');
    expect(state.configured_permissions).toBeNull();
    expect(JSON.stringify(state)).not.toContain(unknown);
  }
});
it('requires explicit native Connected evidence rather than a generic check mark', () => {
  expect(claudeHealthPassed(0, 'Status: ✓ Connected')).toBe(true);
  for (const output of ['✓ Configured', 'Not Connected', 'Failed to connect', 'Pending approval']) expect(claudeHealthPassed(0, output)).toBe(false);
  expect(claudeHealthPassed(1, 'Connected')).toBe(false);
});
