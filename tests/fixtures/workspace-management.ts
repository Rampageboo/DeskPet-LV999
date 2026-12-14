// Test-only composition. Not referenced by the production entry or resource preparation scripts.
// Only Notion HTTP is replaced; native IPC, Service, SQLite and Windows Credential Manager are real.
import { Service } from '../../apps/server/src/core/service.js';
import { Store } from '../../apps/server/src/infra/store.js';
import { WindowsVault } from '../../apps/server/src/infra/vault.js';
import { OfficialNotionAdapter } from '../../apps/server/src/notion/adapter.js';
import { runManagement } from '../../apps/server/src/management/protocol.js';
import { fixtureId } from './workspace-identity.js';
import { createMcpServer } from '../../apps/server/src/mcp/server.js';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { ClientManager } from '../../apps/server/src/management/clients.js';
import { join } from 'node:path';
import { mcpProfile } from '../../apps/server/src/mcp/profile.js';

const directory = process.env.LV999_QA_DIRECTORY;
const seed = process.env.LV999_QA_SEED;
if (!directory || !seed) throw new Error('Isolated QA configuration is required.');
const store = new Store(directory);
const updated = new Map<string,{title?:string;trash?:boolean;time:string}>();
const service = new Service(store, new WindowsVault(), token => {
  const [, kind, tokenSeed] = token.split(':');
  const workspace = kind?.startsWith('alpha') ? 'alpha' : kind;
  const id = fixtureId(seed, workspace ?? 'invalid');
  function pages() {
    return ['root', 'root-two', 'record', 'archived'].map(pageKind => {
      const id=fixtureId(seed!, `${workspace}-${pageKind}`);
      const latest=updated.get(id);
      return { object: 'page', id,
      properties: { custom_title: { id:'title', type: 'title', title: [{ type:'text', plain_text: latest?.title ?? (pageKind.startsWith('root') ? 'Shared root' : pageKind === 'record' ? 'Database record' : 'Archived page') }] } },
      parent: { type: pageKind === 'record' ? 'data_source_id' : 'workspace' }, in_trash: latest?.trash ?? (pageKind === 'archived'),
      last_edited_time: latest?.time ?? '2026-11-01T09:00:00.000Z' };
    });
  }
  const fetchMock: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (kind === 'network') throw new Error(`Untrusted network error ${token}`);
    if (tokenSeed !== seed || kind === 'unauthorized')
      return Response.json({ object: 'error', status: 401, code: 'unauthorized', message: token }, { status: 401 });
    if (request.url.endsWith('/v1/users/me')) {
      return Response.json({ object: 'user', id: fixtureId(seed, 'bot'), type: 'bot',
        bot: { workspace_id: id, workspace_name: kind === 'production' ? 'Honour' : workspace === 'alpha' ? 'Test Alpha' : 'Test Beta' } });
    }
    if (request.url.endsWith('/v1/search')) {
      if (kind === 'forbidden' || kind === 'alpha-forbidden')
        return Response.json({ object: 'error', status: 403, code: 'restricted_resource', message: token }, { status: 403 });
      const body = await request.json() as { query?: string; start_cursor?: string; filter?: { value?: string } };
      if(body.filter?.value==='data_source') return Response.json({object:'list',results:[{
        object:'data_source',id:fixtureId(seed!,'source'),title:[{plain_text:'任务记录'}]}],has_more:false,next_cursor:null});
      if (body.filter?.value === 'page') {
        const all = pages();
        if (body.query === 'slow') await new Promise(resolve => setTimeout(resolve, 700));
        const filtered = body.query && body.query !== 'slow' ? all.filter(page => page.properties.custom_title.title[0].plain_text.toLowerCase().includes(body.query!.toLowerCase())) : all;
        const results = body.query ? filtered : body.start_cursor ? [all[1], all[0]] : [all[0], all[2], all[3]];
        return Response.json({ object: 'list', results, has_more: !body.query && !body.start_cursor, next_cursor: !body.query && !body.start_cursor ? 'qa-page-two' : null });
      }
      return Response.json({ object: 'list', results: workspace === 'beta' ? [] : [
        { object: 'page', id: fixtureId(seed, 'page'), properties: {} },
        { object: 'data_source', id: fixtureId(seed, 'source'), title: [] },
      ], has_more: workspace !== 'beta', next_cursor: workspace === 'beta' ? null : 'qa-next-batch' });
    }
    if (request.url.includes('/v1/blocks/') && request.url.includes('/children')) return Response.json({
      object:'list',has_more:false,next_cursor:null,results:[{object:'block',id:fixtureId(seed,'paragraph'),type:'paragraph',
        paragraph:{rich_text:[{type:'text',plain_text:'这个测试页面只在隔离副本里。'}]},has_children:false,last_edited_time:'2026-11-01T09:00:00.000Z'}],
    });
    if (request.url.includes('/v1/data_sources/')) {
      if(request.url.includes('/query'))return Response.json({results:[pages()[2]],has_more:false,next_cursor:null});
      return Response.json({object:'data_source',id:fixtureId(seed,'source'),title:[{plain_text:'任务记录'}],
        properties:{Name:{type:'title'},Done:{type:'checkbox'}}});
    }
    if (request.url.includes('/v1/pages/')) {
      const pageId = request.url.split('/').at(-1);
      const found = pages().find(page => page.id === pageId);
      if(found && request.method==='PATCH'){
        const value=await request.json() as {properties?:{custom_title?:{title:{text:{content:string}}[]}};in_trash?:boolean};
        const title=value.properties?.custom_title?.title.map(t=>t.text.content).join('');
        updated.set(found.id,{...updated.get(found.id),...(title?{title}:{}),...(value.in_trash===undefined?{}:{trash:value.in_trash}),time:new Date().toISOString()});
        return Response.json(pages().find(p=>p.id===found.id));
      }
      if (found) return Response.json(found);
      return Response.json({ object: 'error', status: 404, code: 'object_not_found', message: token }, { status: 404 });
    }
    throw new Error('Unexpected Notion endpoint in GUI test.');
  };
  return new OfficialNotionAdapter(token, fetchMock);
}, { oauthPort: process.env.LV999_QA_OAUTH_PORT ? Number(process.env.LV999_QA_OAUTH_PORT) : undefined,
  oauth: { token: async (clientId, _secret, grant) => {
    const kind = ('code' in grant && grant.code === 'beta') || ('refresh_token' in grant && grant.refresh_token === fixtureId(seed!, 'beta-refresh')) ? 'beta' : 'alpha';
    return { kind: 'lv999-oauth-v1', client_id: clientId, access_token: `qa:${kind}:${seed}`, refresh_token: fixtureId(seed!, `${kind}-refresh`),
      owner_id: fixtureId(seed!, 'owner'), identity: { workspace_id: fixtureId(seed!, kind), workspace_name: kind === 'alpha' ? 'Test Alpha' : 'Test Beta', bot_id: fixtureId(seed!, 'bot') } };
  } }, clients: new ClientManager(directory, { home: directory, codexHome: join(directory, 'client-profile'), claudeConfig: join(directory, 'claude-profile.json'),
  transportEnv: { LV999_QA_DIRECTORY: directory, LV999_QA_SEED: seed } }) });
await service.initialize();
if (process.argv[2] === 'mcp') {
  const args = process.argv.slice(2);
  const p=mcpProfile(args);
  const server=createMcpServer(service,p.actor,p.writes,p.projects,p.reads,p.boards,p.boardsOnly);
  await server.connect(new StdioServerTransport());
  process.stdin.once('end', () => { void server.close().finally(() => store.close()); });
} else { await runManagement(service);await service.oauth.close();store.close(); }
