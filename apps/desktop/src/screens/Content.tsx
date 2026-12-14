import { useRef, useState } from 'react';
import type { Snapshot } from '../../../../packages/contracts/src/index.js';
import type { Destination, Navigate } from '../console/pages.js';
import { PageBrowser } from '../components/PageBrowser.js';
import { setWorkspaceWrites } from '../ipc/backend.js';
import { connectionLabel, problem, roleName } from '../features/notion/labels.js';
import { exactTarget, routeSelection, selectTarget, type Selection } from '../features/notion/contentRules.js';
import { PageEditor } from '../features/notion/PageEditor.js';
import { Databases } from '../features/notion/Databases.js';
import { useWrites, WriteHistory } from '../features/notion/Writes.js';

type Props = {data:Snapshot;refresh:()=>Promise<void>;destination?:Destination;navigate:Navigate};
type Tab = 'pages'|'databases'|'history';

export function Content({data,refresh,destination,navigate}:Props) {
  const [selection,select]=useState(()=>selectTarget(data,destination));
  const [pageId,setPageId]=useState(()=>destination?.page?.workspace_id===selection.workspaceId ? destination.page.id : '');
  const [tab,setTab]=useState<Tab>('pages');
  const [changing,setChanging]=useState(false);
  const [error,setError]=useState('');
  const body=useRef<HTMLDivElement>(null);
  const consent=useRef<HTMLDialogElement>(null);
  const discard=useRef<HTMLDialogElement>(null);
  const proceed=useRef<(()=>void)|null>(null);
  const permissionLock=useRef(false);
  const target=exactTarget(data,selection);
  const workspace=data.workspaces.find(w=>w.id===selection.workspaceId);
  const route=data.projects.find(p=>p.project_key===selection.route?.key);
  const source=workspace?.access_role==='source';
  const writable=!!(target && workspace?.write_enabled && !source && data.capabilities.content_write);
  const writes=useWrites({target, permitted:writable, data, refresh});
  const locked=changing||writes.locked;
  function leave(action:()=>void) {
    if (locked) return;
    if(body.current?.querySelector('[data-notion-dirty="true"]')){
      proceed.current=action;discard.current?.showModal();return;
    }
    action();
  }
  function choose(next:Selection){
    leave(()=>{
      writes.reset();setError('');
      select(next);setPageId(next.route?.rootId??'');setTab('pages');
    });
  }
  function open(id:string) {
    setPageId(id);setTab('pages');
  }
  async function setAccess(enabled:boolean) {
    if (permissionLock.current||!workspace||source||locked) return;
    permissionLock.current=true;setChanging(true);setError('');
    try {
      const r=await setWorkspaceWrites(workspace.id,enabled,enabled&&workspace.environment==='production'?workspace.id:undefined);
      if(!r.ok){setError(problem(r));return;}
      consent.current?.close();
      await refresh();
    }catch{setError('权限变更结果未知。请刷新状态，核对工作区后再操作。');}
    finally{permissionLock.current=false;setChanging(false);}
  }
  if(!data.workspaces.length && !selection.workspaceId) return <section className="n-card n-intro">
    <h2>先连接工作区</h2><p>连接后可直接查看共享页面。需要限定写入范围时，再绑定项目根页面。</p>
    <button className="primary" onClick={()=>navigate('Workspaces')}>前往工作区</button></section>;
  const stale=!!selection.workspaceId&&!target;
  return <>
    <section className="n-card n-target" aria-label="内容目标">
      <div className="n-pair">
        <label className="form-field">工作区
          <select value={selection.workspaceId} disabled={locked} onChange={e=>choose({workspaceId:e.target.value})}>
            <option value="">请选择工作区</option>
            {!workspace && selection.workspaceId && <option value={selection.workspaceId}>原工作区不可用</option>}
            {data.workspaces.map(w=><option value={w.id} key={w.id}>{connectionLabel(w)}</option>)}
          </select>
        </label>
        <label className="form-field">项目路由
          <select value={selection.route?.key??''} disabled={locked} onChange={e=>{
            const next=data.projects.find(p=>p.project_key===e.target.value);
            if(next)choose(routeSelection(next));else choose({workspaceId:selection.workspaceId});
          }}>
            <option value="">直接使用工作区</option>
            {!route && selection.route && <option value={selection.route.key}>原路由不可用</option>}
            {data.projects.map(p=><option key={p.project_key} value={p.project_key}>{p.project_key} · {p.name}</option>)}
          </select>
        </label>
      </div>
      {stale ? <div role="alert" className="form-error">工作区或路由版本已改变，旧页面不再接受写入。请核对目标。
        {route && <button disabled={locked} onClick={()=>choose(routeSelection(route))}>使用最新路由并打开根页面</button>}</div>
        : workspace ? <>
          <div className="n-row n-item">
            <div className="n-line"><span className={'n-pill '+(writable?'warn':'')}>{writable?'已开启写入':'只读'}</span>
              <strong>{roleName(workspace)}{route?' · '+route.project_key+' → '+route.root_page.title:''}</strong></div>
            {!source && <button disabled={locked} onClick={()=>{
              if(!writable && workspace.environment==='production'){setError('');consent.current?.showModal();}
              else void setAccess(!writable);
            }}>{writable?'关闭内容写入':'开启内容写入'}</button>}
          </div>
          {route && <div className="n-row"><p className="n-sub">可浏览此工作区的共享内容，项目写入只限根页面及其下级。</p>
            {route.root_page.id!==pageId && <button disabled={locked} onClick={()=>leave(()=>open(route.root_page.id))}>打开项目根页面</button>}</div>}
          {source && <p className="n-sub">来源连接只能读取，无法开启写入。</p>}
        </> : <p>请选择工作区，或直接选择一个项目以打开根页面。</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {changing && <span data-preserve="true" hidden/>}
    </section>
    <div className="n-chips n-tabs" role="group" aria-label="内容功能">
      {([['pages','页面'],['databases','数据库'],['history','审批与结果']] as const).map(([id,label])=>
        <button key={id} aria-pressed={tab===id} disabled={locked} onClick={()=>{if(tab!==id)leave(()=>{setTab(id);writes.reset();setPageId('');});}}>{label}</button>)}
    </div>
    {writes.feedback}
    <div ref={body}>
      <fieldset className="n-fields" disabled={locked} key={selection.workspaceId+'|'+(selection.route?.key??'')+'|'+selection.route?.revision}>
        {tab==='history' ? <WriteHistory data={data} generation={writes.generation} inspect={writes.inspect}/> :
          workspace && (tab==='databases'
            ? <Databases workspace={workspace.id} writable={writable} write={writes.run} open={open} leave={leave}/>
            : pageId ? <PageEditor key={pageId} workspace={workspace.id} pageId={pageId} writable={writable}
                write={writes.run} leave={leave} back={()=>{writes.reset();setPageId('');}} open={open}/>
              : <section className="n-card"><PageBrowser workspaceId={workspace.id} onOpen={p=>open(p.id)} onStateChange={refresh}/></section>)}
      </fieldset>
    </div>
    <dialog ref={consent} className="connection-dialog n-modal" aria-labelledby="enable-title"
      onCancel={e=>{if(changing)e.preventDefault();}}>
      <h2 id="enable-title">开启正式工作区写入？</h2>
      <p><strong>{workspace?.label}</strong> · {workspace?.verified_name}</p><code>{selection.workspaceId}</code>
      <p>此操作对整个工作区生效。客户端仍需单独分配写入权限，回收站和结构变更仍要逐项确认。随时可以离线关闭写入。</p>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions"><button autoFocus disabled={changing} onClick={()=>consent.current?.close()}>保持只读</button>
        <button className="primary" disabled={changing||!target||source} onClick={()=>void setAccess(true)}>确认开启写入</button></div>
    </dialog>
    <dialog className="connection-dialog n-modal" ref={discard} aria-labelledby="discard-title" onCancel={()=>{proceed.current=null;}}>
      <h2 id="discard-title">放弃当前草稿？</h2><p>切换后将清空未提交的内容，不会写入 Notion。</p>
      <div className="dialog-actions">
        <button autoFocus onClick={()=>{proceed.current=null;discard.current?.close();}}>继续编辑</button>
        <button onClick={()=>{discard.current?.close();proceed.current?.();proceed.current=null;}}>放弃并切换</button>
      </div>
    </dialog>
  </>;
}
