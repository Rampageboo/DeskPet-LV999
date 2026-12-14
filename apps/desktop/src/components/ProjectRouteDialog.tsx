import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AccessiblePage, ProjectRoute, SaveProjectRequest, WorkspaceView } from '../../../../packages/contracts/src/index.js';
import { PageBrowser } from './PageBrowser.js';

export function ProjectRouteDialog({ workspaces, routes, route, initialPage, busy, failure, onClose, onSave, refresh }: {
  workspaces: WorkspaceView[]; routes: ProjectRoute[]; route?: ProjectRoute; initialPage?: AccessiblePage; busy: boolean; failure: string | null;
  onClose: () => void; onSave: (input: SaveProjectRequest) => Promise<void>; refresh: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [key, setKey] = useState(route?.project_key ?? '');
  const [name, setName] = useState(route?.name ?? '');
  const [workspace, setWorkspace] = useState(route?.workspace_id ?? initialPage?.workspace_id ?? workspaces[0]?.id ?? '');
  const [root, setRoot] = useState<AccessiblePage | null>(route?.root_page ?? initialPage ?? null);
  const [choosing, setChoosing] = useState(!route && !initialPage);
  const sameName = routes.filter(existing => existing.project_key !== route?.project_key &&
    existing.name.normalize('NFKC').trim().toLowerCase() === name.normalize('NFKC').trim().toLowerCase());
  useEffect(() => { dialog.current?.showModal(); return () => dialog.current?.close(); }, []);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || choosing || !root || !root.root_eligible || !workspaces.some(w=>w.id===workspace) || root.workspace_id !== workspace) return;
    void onSave({ project_key: key.trim(), name:name.trim(), workspace_id: workspace, root_page_id: root.id, expected_revision: route?.revision ?? 0 });
  }
  return <dialog ref={dialog} className="connection-dialog routing-dialog n-modal" aria-labelledby="route-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <h2 id="route-title">{route ? '编辑项目路由' : '绑定项目'}</h2>
      <p className="field-hint">项目标识以字母开头，可用字母、数字、下划线和短横线，最多 32 位。保存只更新本地路由。</p>
      <fieldset disabled={busy} className="route-fields"><label className="form-field">项目标识<input aria-label="项目标识" value={key} required maxLength={32}
        pattern={'[A-Za-z][A-Za-z0-9_\\-]{0,31}'} readOnly={Boolean(route)} autoFocus onChange={event => setKey(event.target.value)} /></label>
        <label className="form-field">项目名称<input aria-label="项目名称" value={name} required maxLength={80} onChange={event => setName(event.target.value)} /></label>
        <label className="form-field route-workspace">目标工作区<select aria-label="目标工作区" value={workspace} required onChange={event => { setWorkspace(event.target.value); setRoot(null); setChoosing(true); }}>
          {workspaces.map(item => <option key={item.id} value={item.id}>{item.label} · {item.id.slice(0, 8)}</option>)}
        </select></label>
      </fieldset>
      {sameName.length ? <p role="note" className="notice">与这些项目重名：{sameName.map(item => item.project_key).join(', ')}。请通过项目标识定位。</p> : null}
      {choosing && <fieldset disabled={busy} className="browser-fields">{workspace ? <PageBrowser key={workspace} workspaceId={workspace} onStateChange={refresh} onSelect={page => {
        if (page.workspace_id === workspace) {setRoot(page);setChoosing(false);}
      }} /> : <p>请先连接工作区。</p>}</fieldset>}
      <section className="route-target" aria-label="目标位置"><h3>目标位置</h3>{root && root.workspace_id === workspace ? <>
        <strong>{key.trim().toUpperCase() || '项目标识'} → {workspaces.find(item => item.id === workspace)?.label} → {root.title}</strong>
        <details><summary>目标详情</summary><p className="mono">工作区 ID：{workspace}<br />页面 ID：{root.id}</p></details>
        <button type="button" disabled={busy} onClick={()=>setChoosing(v=>!v)}>{choosing?'保留当前页面':'更换根页面'}</button>
      </> : <p>请核对页面，再点击「设为项目根页面」。</p>}</section>
      {failure ? <p role="alert" className="form-error">{failure}</p> : null}
      {busy ? <p role="status">正在验证工作区和根页面并保存本地路由…</p> : null}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="primary" disabled={busy || choosing || !key.trim() || !name.trim() || !root?.root_eligible || root.workspace_id !== workspace || !workspaces.some(w=>w.id===workspace)}>保存路由</button></div>
    </form>
  </dialog>;
}
