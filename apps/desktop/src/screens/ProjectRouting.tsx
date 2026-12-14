import { useMemo, useRef, useState } from 'react';
import type { AccessiblePage, ProjectRoute, SaveProjectRequest, Snapshot } from '../../../../packages/contracts/src/index.js';
import type { Destination, Navigate } from '../console/pages.js';
import { ProjectRouteDialog } from '../components/ProjectRouteDialog.js';
import { dateTime, problem } from '../features/notion/labels.js';
import { resolveProject, saveProject, setupMessageBoard, setBoardPosting } from '../ipc/backend.js';
import { BackupDetails } from './OtherScreens.js';

interface Props { data: Snapshot; refresh: () => Promise<void>; navigate: Navigate; destination?: Destination }

export function ProjectRouting({ data, refresh, navigate, destination }: Props) {
  const targets = data.workspaces.filter(w => w.access_role !== 'source');
  const initial = destination?.page;
  const [dialog, setDialog] = useState<{route?:ProjectRoute; page?:AccessiblePage} | null>(() =>
    initial?.root_eligible && initial.workspace_id === destination?.workspaceId && targets.some(w=>w.id===initial.workspace_id)
      ? {page:initial} : null);
  const [filter, setFilter] = useState(destination?.projectKey ?? '');
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const [name, setName] = useState('');
  const [resolved, setResolved] = useState<ProjectRoute | null>(null);
  const boards=useMemo(()=>new Map(data.boards.map(b=>[b.project_key,b])),[data.boards]);
  const locked = useRef(false);
  const backups = useMemo(()=>new Map(data.jobs.map(j=>[j.project_key,j])),[data.jobs]);
  const routes = useMemo(()=>new Map(data.projects.map(p=>[p.project_key,p])),[data.projects]);
  const workspaces = useMemo(()=>new Map(data.workspaces.map(w=>[w.id,w])),[data.workspaces]);
  const matches = (items: (string | undefined)[]) => items.join(' ').toLowerCase().includes(filter.trim().toLowerCase());
  const visible = data.projects.filter(p=>{
    const job=backups.get(p.project_key);
    return (!changed || job?.route_current === false) && matches([p.project_key,p.name,p.root_page.title,p.root_page.id,
      workspaces.get(p.workspace_id)?.label,job?.snapshot_sha256,job && workspaces.get(job.source_workspace_id)?.label]);
  });
  const detached = data.jobs.filter(j=>!routes.has(j.project_key) && matches([j.project_key,j.snapshot_sha256]));

  async function action(run:()=>Promise<void>, uncertain:string) {
    if (locked.current) return;
    locked.current=true;
    setBusy(true); setNotice(''); setFailure(''); setResolved(null);
    try { await run(); } catch { setFailure(uncertain); }
    finally { locked.current=false; setBusy(false); }
  }
  function save(input:SaveProjectRequest) {
    return action(async()=>{
      const r=await saveProject(input);
      if(!r.ok){setFailure(problem(r));return;}
      setDialog(null);setFilter('');setChanged(false);
      setNotice('已保存本地路由 '+r.data!.project_key+'，Notion 内容未修改。');
      await refresh();
    },'未收到保存结果，请先刷新并核对路由版本。');
  }
  function check(key?:string) {
    return action(async()=>{
      const r=await resolveProject(key?{project_key:key}:{name});
      if(r.ok) setResolved(r.data); else setFailure(problem(r));
      await refresh();
    },'暂时无法核对根页面。');
  }
  function boardAction(route:ProjectRoute, enabled?:boolean) {
    return action(async()=>{
      const r=enabled===undefined ? await setupMessageBoard(route.project_key, route.revision)
        : await setBoardPosting(route.project_key,enabled);
      if(!r.ok)setFailure(problem(r));
      else setNotice(route.project_key+' 留言板已更新，留言不会自动唤起 AI。');
      await refresh();
    },'留言板结果未知，请刷新后核对同一项目。');
  }
  function open(route?: ProjectRoute) { setFailure('');setResolved(null);setNotice('');setDialog({route}); }
  function visit(route: ProjectRoute) {
    navigate('Content',{workspaceId:route.workspace_id,projectKey:route.project_key,revision:route.revision,page:route.root_page});
  }
  const valid = resolved && routes.get(resolved.project_key)?.revision === resolved.revision;
  const canAdd=!!targets.length && data.capabilities.routing;
  return <>
    {busy && <span hidden data-preserve="true"/>}
    {data.projects.length>0 && <div className="find-toolbar">
      <input type="search" aria-label="搜索项目路由" value={filter} placeholder={data.jobs.length?'项目、工作区、根页面或快照校验值':'项目标识、名称、工作区或根页面'} onChange={e=>setFilter(e.target.value)}/>
      {data.jobs.length>0 && <label><input type="checkbox" checked={changed} onChange={e=>setChanged(e.target.checked)}/>仅备份目标变更</label>}
      <span role="status">{visible.length} / {data.projects.length} 个项目</span>
      <button className="primary" disabled={busy||!canAdd} onClick={()=>open()}>绑定项目</button>
    </div>}
    {!data.projects.length && <section className="n-card n-intro">
      <h2>{canAdd?'绑定第一个项目':'先连接目标工作区'}</h2>
      <p>{canAdd?'选择一个共享的普通页面作为根页面。AI 使用项目标识即可找到它，保存路由不会修改 Notion 内容。'
        :'只读来源不能接收项目。连接目标工作区后，就能选择根页面。'}</p>
      {canAdd ? <button className="primary" onClick={()=>open()}>绑定项目</button> :
        <button className="primary" onClick={()=>navigate('Workspaces')}>前往工作区</button>}
    </section>}
    {failure && !dialog && <p role="alert" className="form-error">{failure}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {valid && <section className="route-target" aria-label="已核对的路由"><h3>{resolved.project_key} → {resolved.root_page.title}</h3>
      <p role="status">已确认 {workspaces.get(resolved.workspace_id)?.label} 的工作区身份与页面访问权限。写入权限独立设置。</p>
      <p className="mono">工作区 ID：{resolved.workspace_id}<br/>页面 ID：{resolved.root_page.id}</p>
      <button onClick={()=>visit(resolved)}>打开已核对的页面</button>
    </section>}
    {data.projects.length>0 && !visible.length && <div className="n-card"><p>没有匹配的项目。</p>
      <button onClick={()=>{setChanged(false);setFilter('');}}>清空筛选</button></div>}
    {visible.map(route=>{
      const board = boards.get(route.project_key);
      const same = board && board.route_revision===route.revision && board.workspace_id===route.workspace_id && board.root_page_id===route.root_page.id;
      const collisions = data.projects.filter(p=>p.project_key!==route.project_key && p.name.normalize('NFKC').trim().toLowerCase()===route.name.normalize('NFKC').trim().toLowerCase());
      const job=backups.get(route.project_key);
      return <section key={route.project_key} className="project-route n-card" aria-label={'项目 '+route.project_key}>
        <div className="n-row"><div className="n-line"><span className="n-pill key">{route.project_key}</span><h2>{route.name}</h2></div>
          <span className="n-sub">版本 {route.revision}</span></div>
        <p className="n-path">{workspaces.get(route.workspace_id)?.label ?? '工作区不可用'} <span aria-hidden="true">→</span> <strong>{route.root_page.title}</strong></p>
        {collisions.length>0 && <p role="note" className="notice">与 {collisions.map(p=>p.project_key).join('、')} 同名，请使用项目标识。</p>}
        <div className="workspace-actions">
          <button className="primary" disabled={busy} onClick={()=>visit(route)}>打开根页面</button>
          <button disabled={busy} onClick={()=>void check(route.project_key)}>验证路由</button>
          <button disabled={busy || !canAdd} onClick={()=>open(route)}>编辑路由</button>
        </div>
        <details className="n-details"><summary>目标详情 · 上次核对 {dateTime(route.validated_at)}</summary>
          <dl><dt>工作区 ID</dt><dd className="mono">{route.workspace_id}</dd><dt>页面 ID</dt><dd className="mono">{route.root_page.id}</dd></dl></details>
        <details className="n-details"><summary>项目留言板 · {!board?'未配置':!same?'需重新核对':board.enabled?'允许追加':'已暂停追加'}</summary>
            {!same && <p>{board?'旧留言板保留。若根页面发生变化，将在新根页面下创建留言板。':'创建会在此 Notion 根页面下新增一个「留言板」子页面。'}</p>}
            <p className="n-sub">留言权限与通用写入分开管理。新留言不会自动触发 AI 对话。</p>
            {board && <p className="mono">{board.url ?? board.page_id}</p>}
            <div className="workspace-actions">
              {board && <button disabled={busy} onClick={async()=>{
                try {await navigator.clipboard.writeText(board.url??'https://app.notion.com/p/'+board.page_id.replaceAll('-',''));setNotice('已复制留言板链接。');}
                catch {setFailure('复制失败，请手动复制上方链接或 ID。');}
              }}>复制留言板链接</button>}
              {same ? <button disabled={busy} onClick={()=>void boardAction(route,!board.enabled)}>{board.enabled?'暂停追加':'启用追加'}</button>
                : <button disabled={busy} onClick={()=>void boardAction(route)}>{board?'按当前路由重新配置':'在 Notion 创建留言板'}</button>}
            </div>
        </details>
        {job && <BackupDetails job={job} data={data}/>}
      </section>;
    })}
    {detached.map(job=><section className="n-card" key={job.id}><h2>{job.project_key} · 旧路由备份</h2><BackupDetails job={job} data={data}/></section>)}
    {!!data.projects.length && <details className="n-card n-resolve"><summary>按完整项目名称验证</summary>
      <div className="page-search"><label>完整项目名称<input maxLength={80} disabled={busy} value={name} onChange={e=>setName(e.target.value)}/></label>
        <button disabled={busy||!name.trim()} onClick={()=>void check()}>验证名称</button></div></details>}
    {dialog && <ProjectRouteDialog workspaces={targets} routes={data.projects} route={dialog.route} initialPage={dialog.page}
      busy={busy} failure={failure} onClose={()=>{setFailure('');setDialog(null);}} onSave={save} refresh={refresh}/>}
  </>;
}
