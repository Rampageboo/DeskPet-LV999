import { useEffect,useRef,useState } from 'react';
import type { ProjectRoute, SaveProjectRequest, Snapshot } from '../../../../packages/contracts/src/index.js';
import { EmptyState } from '../components/Primitives.js';
import { ProjectRouteDialog } from '../components/ProjectRouteDialog.js';
import { resolveProject, saveProject,listMessageBoards,setupMessageBoard,setBoardPosting } from '../ipc/backend.js';
import type {MessageBoard} from '../../../../packages/contracts/src/boards.js';

export function ProjectRouting({ data, refresh }: { data: Snapshot; refresh: () => Promise<void> }) {
  const actionLock=useRef(false),boardEpoch=useRef(0);
  const [filter, setFilter] = useState('');
  const [dialog, setDialog] = useState<{ route?: ProjectRoute } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resolveName, setResolveName] = useState('');
  const [resolved, setResolved] = useState<ProjectRoute | null>(null);
  const [boards,setBoards]=useState<MessageBoard[]>([]);
  const routeSignature=data.projects.map(p=>`${p.project_key}/${p.revision}`).join('|');
  async function loadBoards(){const generation=++boardEpoch.current;try{const response=await listMessageBoards();if(generation!==boardEpoch.current)return;if(response.ok)setBoards(response.data!);else{setBoards([]);setFailure(response.errors.join(' '));}}catch{if(generation===boardEpoch.current){setBoards([]);setFailure('留言板配置读取失败，请刷新后再操作。');}}}
  useEffect(()=>{void loadBoards();return()=>{boardEpoch.current++;};},[routeSignature]);
  async function boardAction(route:ProjectRoute,enabled?:boolean){if(actionLock.current)return;actionLock.current=true;setBusy(true);setFailure(null);setNotice(null);try{const response=enabled===undefined?await setupMessageBoard(route.project_key,route.revision):await setBoardPosting(route.project_key,enabled);if(!response.ok)setFailure(`${response.code}: ${response.errors.join(' ')}`);else setNotice('Message-board configuration saved. Posting never triggers a turn.');await loadBoards();}catch{setFailure('Message-board result unknown. Retry the same setup to check its saved outcome.');}finally{actionLock.current=false;setBusy(false);}}
  const visible = data.projects.filter(route => [route.project_key, route.name, route.root_page.title,
    data.workspaces.find(w => w.id === route.workspace_id)?.label ?? ''].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  function open(route?: ProjectRoute) { setFailure(null); setDialog({ route }); }
  async function save(input: SaveProjectRequest) {
    if(actionLock.current)return;actionLock.current=true;setBusy(true); setFailure(null); setNotice(null); setResolved(null);
    try {
      const response = await saveProject(input);
      if (response.ok) { setDialog(null); setNotice(`Mapping ${response.data!.project_key} saved. No Notion content was changed.`); await refresh(); }
      else setFailure(`${response.code}: ${response.errors.join(' ')}`);
    } catch { setFailure('Backend response unavailable. Restart and refresh before retrying; the save result is unknown.'); }
    finally { actionLock.current=false;setBusy(false); }
  }
  async function resolve(projectKey?: string) {
    if(actionLock.current)return;actionLock.current=true;setFailure(null);setBusy(true); setNotice(null); setResolved(null);
    try {
      const response = await resolveProject(projectKey ? { project_key: projectKey } : { name: resolveName });
      if (response.ok) { setResolved(response.data!); setNotice('The exact workspace identity and root page are accessible. This does not grant content-write permission.'); }
      else setNotice(`${response.code}: ${response.errors.join(' ')}`);
      await refresh();
    } catch { setNotice('Backend unavailable. Route access could not be checked.'); }
    finally { actionLock.current=false;setBusy(false); }
  }
  return <>
    <p className="notice">用唯一项目 key 将 AI 指向准确的工作区与根页面。路由保存只修改本地配置；创建留言板会在该根页面下新增页面，留言不会自动触发 AI 回合。</p>
    <div className="section-toolbar">
      <button className="primary" disabled={busy || !data.capabilities.routing || !data.workspaces.some(w=>w.access_role!=='source')} onClick={() => open()}>Add mapping</button></div>
    {!data.workspaces.length ? <p className="hint">Connect a Workspace before adding a mapping.</p> : null}
    {notice ? <p role="status" className="notice">{notice}</p> : null}
    {failure&&!dialog?<p role="alert" className="form-error">{failure}</p>:null}
    {resolved ? <section className="route-target" aria-label="Resolved route"><h3>{resolved.project_key} → {resolved.root_page.title}</h3>
      <p>{data.workspaces.find(w => w.id === resolved.workspace_id)?.label} · {resolved.name}</p><p className="mono">Workspace: {resolved.workspace_id}<br />Page: {resolved.root_page.id}</p>
      <p className="hint">Checked {new Date(resolved.validated_at).toLocaleString()}. Revision {resolved.revision}.</p></section> : null}
    <p className="field-hint">{visible.length} / {data.projects.length} 条项目路由</p>
    <label className="form-field route-filter">Filter mappings<input aria-label="Filter mappings" value={filter} onChange={event => setFilter(event.target.value)} /></label>
    {visible.length ? <div className="project-list">{visible.map(route => {
      const board=boards.find(b=>b.project_key===route.project_key);
      const boardCurrent=board&&board.route_revision===route.revision&&board.workspace_id===route.workspace_id&&board.root_page_id===route.root_page.id;
      const sameName = data.projects.filter(other => other.project_key !== route.project_key && other.name.normalize('NFKC').trim().toLowerCase() === route.name.normalize('NFKC').trim().toLowerCase());
      return <section className="project-route" key={route.project_key} aria-label={`Mapping ${route.project_key}`}><div className="list-row"><h2>{route.project_key} · {route.name}</h2><span className="field-hint">Revision {route.revision}</span></div>
        <dl><dt>Workspace</dt><dd>{data.workspaces.find(w => w.id === route.workspace_id)?.label ?? 'Unavailable workspace'}<small className="mono">{route.workspace_id}</small></dd>
          <dt>Root page</dt><dd>{route.root_page.title}<small className="mono">{route.root_page.id}</small></dd>
          <dt>Saved validation</dt><dd>{new Date(route.validated_at).toLocaleString()}</dd></dl>
        {sameName.length ? <p className="notice">Name also used by {sameName.map(other => other.project_key).join(', ')}. Name-based resolution is ambiguous; use a key.</p> : null}
        <div className="workspace-actions"><button disabled={busy} onClick={() => open(route)}>Edit mapping</button><button disabled={busy} onClick={() => void resolve(route.project_key)}>Check route</button></div>
        <div className="message-board-summary"><h3>Notion 留言板</h3>{board?<>{!boardCurrent?<p role="alert" className="notice">项目路由已变更。旧留言板保留，请先按当前路由重新验证 / 配置。</p>:null}<p>{board.enabled?'MCP append enabled':'MCP posting paused'} · no automatic turns</p><p className="mono">{board.url??board.page_id}</p><div className="workspace-actions"><button disabled={busy} onClick={()=>{if(!navigator.clipboard){setFailure('Copy unavailable. Use the link above.');return;}void navigator.clipboard.writeText(board.url??`https://app.notion.com/p/${board.page_id.replaceAll('-','')}`).then(()=>setNotice('Message-board link copied.'),()=>setFailure('Copy unavailable. Use the link above.'));}}>Copy board link</button><button disabled={busy||!boardCurrent} onClick={()=>void boardAction(route,!board.enabled)}>{board.enabled?'Pause board posting':'Enable board posting'}</button>{!boardCurrent?<button disabled={busy} onClick={()=>void boardAction(route)}>Reconfigure message board</button>:null}</div></>:<><button disabled={busy} onClick={()=>void boardAction(route)}>Create / verify message board</button></>}</div>
      </section>;
    })}</div> : <EmptyState title={data.projects.length ? 'No matching mappings' : 'No project routes configured'}>Add an exact project key, workspace and inspected root page.</EmptyState>}
    <section className="name-resolution"><h2>Resolve a project name</h2>
      <div className="page-search"><label>Exact project name<input aria-label="Exact project name" maxLength={80} disabled={busy} value={resolveName} onChange={event => setResolveName(event.target.value)} /></label>
        <button disabled={busy || !resolveName.trim()} onClick={() => void resolve()}>Resolve name</button></div></section>
    {dialog ? <ProjectRouteDialog workspaces={data.workspaces.filter(w=>w.access_role!=='source')} routes={data.projects} route={dialog.route} busy={busy} failure={failure} onClose={() => setDialog(null)} onSave={save} refresh={refresh} /> : null}
  </>;
}
