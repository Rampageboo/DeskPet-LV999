import { join } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { WorkspaceInput, WorkspaceRef, Actor,ProjectKey, result } from '../../../../packages/contracts/src/index.js';
import { Service } from '../core/service.js';
import { Store } from '../infra/store.js';
import { WindowsVault } from '../infra/vault.js';
import { createMcpServer } from '../mcp/server.js';
import { runManagement } from '../management/protocol.js';
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareManagedMcp} from '../infra/managed-mcp.js';
import {ClientManager} from '../management/clients.js';

const args = process.argv.slice(2);
const mode = args.shift() ?? 'mcp';
const flag = (key: string) => { const i = args.indexOf(key); return i < 0 ? undefined : args[i + 1]; };
const dataDir = flag('--data-dir') ?? join(process.env.LOCALAPPDATA ?? process.cwd(), 'com.rampageboo.lv999');
const store = new Store(dataDir);
const managed=mode==='management'&&process.env.LV999_DESKTOP_PID?await prepareManagedMcp(dataDir,dirname(fileURLToPath(import.meta.url))):undefined;
const service = new Service(store, new WindowsVault(),undefined,managed?{clients:new ClientManager(dataDir,managed)}:undefined);
const resumed = process.env.LV999_BACKEND_RESUMED === '1'; delete process.env.LV999_BACKEND_RESUMED;
await service.initialize(!resumed);

if (mode === 'management') {
  if(process.env.LV999_DESKTOP_PID)store.recoverAppUpdate();
  await runManagement(service);
  await service.oauth.close();
  store.close();
} else if (mode === 'mcp') {
  const parsedActor = Actor.safeParse(flag('--client'));
  const actor = parsedActor.success && parsedActor.data !== 'human' ? parsedActor.data : undefined;
  const writeIds=args.flatMap((arg,index)=>arg==='--write-workspace'?[args[index+1]?.toLowerCase()]:[]).filter(Boolean) as string[];
  const projectKeys=args.flatMap((arg,index)=>arg==='--write-project'?[args[index+1]?.toUpperCase()]:[]).filter(Boolean) as string[];
  if(writeIds.some(id=>!WorkspaceRef.safeParse({workspace_id:id}).success))throw new Error('INVALID_WRITE_SCOPE');
  const readIds=args.flatMap((arg,index)=>arg==='--read-workspace'?[args[index+1]?.toLowerCase()]:[]).filter(Boolean) as string[];
  if(readIds.some(id=>!WorkspaceRef.safeParse({workspace_id:id}).success))throw new Error('INVALID_READ_SCOPE');
  const boardProjects=args.flatMap((arg,index)=>arg==='--board-project'?[args[index+1]?.toUpperCase()]:[]).filter(Boolean) as string[];
  if(boardProjects.some(key=>!ProjectKey.safeParse(key).success))throw new Error('INVALID_BOARD_SCOPE');
  const server = createMcpServer(service, actor,writeIds,projectKeys.length?projectKeys:undefined,args.includes('--read-scoped')||readIds.length?readIds:undefined,boardProjects,args.includes('--boards-only'));
  await server.connect(new StdioServerTransport());
  process.stdin.once('end', () => { void server.close().finally(() => store.close()); });
} else if (mode === 'cli') {
  try {
    const command = args[0] ?? 'status';
    if (command === 'register') {
      store.add(WorkspaceInput.parse({ id: flag('--workspace-id')?.toLowerCase(), label: flag('--label'), environment: flag('--environment')??(args.includes('--test') ? 'test' : undefined) }));
      console.log(JSON.stringify(result({ status: 'Configured', note: 'Run verify after secure token enrollment.' })));
    } else if (command === 'verify') {
      const { workspace_id } = WorkspaceRef.parse({ workspace_id: flag('--workspace-id')?.toLowerCase() });
      const value = await service.verify(workspace_id);
      console.log(JSON.stringify(value));
      if (!value.ok) process.exitCode = 1;
    } else if (command === 'status') console.log(JSON.stringify(service.snapshot(), null, 2));
    else if (command === 'projects') console.log(JSON.stringify(service.listProjects()));
    else if (command === 'resolve') {
      const value = await service.resolveProject({ ...(flag('--project-key') ? { project_key: flag('--project-key') } : { name: flag('--name') }) });
      console.log(JSON.stringify(value)); if (!value.ok) process.exitCode = 1;
    } else if (command === 'map') {
      const value = await service.saveProject({ project_key: flag('--project-key'), name: flag('--name'), workspace_id: flag('--workspace-id'),
        root_page_id: flag('--root-page-id'), expected_revision: Number(flag('--expected-revision') ?? NaN) });
      console.log(JSON.stringify(value)); if (!value.ok) process.exitCode = 1;
    }
    else throw new Error('INVALID_INPUT');
  } catch {
    console.error(JSON.stringify(result(null, null, 'INVALID_INPUT', ['Use status, register, verify, projects, resolve or map. See docs/setup-windows.md for required arguments.'])));
    process.exitCode = 1;
  } finally { store.close(); }
} else { console.error('Unknown entry mode. Use mcp, management or cli.'); store.close(); process.exitCode = 1; }
