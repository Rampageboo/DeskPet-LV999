import { useRef, useState } from 'react';
import type { Snapshot, WorkspaceView,WorkspaceEnvironmentId } from '../../../../packages/contracts/src/index.js';
import { connectWorkspace, reauthorizeWorkspace, verifyWorkspace, refreshOAuth } from '../ipc/backend.js';
import { EmptyState, Status } from '../components/Primitives.js';
import { WorkspaceConnectionDialog } from '../components/WorkspaceConnectionDialog.js';
import { PageBrowser } from '../components/PageBrowser.js';
import { NotionOAuthDialog } from '../components/NotionOAuthDialog.js';
export function Workspaces({ data, refresh }: { data: Snapshot; refresh: () => Promise<void> }) {
  const actionLock=useRef(false);
  const [filter,setFilter]=useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [dialog, setDialog] = useState<{ workspace?: WorkspaceView } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [oauth, setOAuth] = useState<{ workspace?: WorkspaceView } | null>(null);
  async function verify(id: string) {
    if(actionLock.current)return;actionLock.current=true;setBusy(id); setMessage(null); setWarnings([]);
    try { const response = await verifyWorkspace(id); setMessage(response.ok ? 'Workspace identity and read access verified.' : `${response.code}: ${response.errors.join(' ')}`); setWarnings(response.warnings); await refresh(); }
    catch { setMessage('Backend unavailable. Restart DeskPet LV999 to retry.'); } finally { actionLock.current=false;setBusy(null); }
  }
  async function renew(id: string) {
    if(actionLock.current)return;actionLock.current=true;setBusy(id); setMessage(null); setWarnings([]);
    try { const response = await refreshOAuth(id); setMessage(response.ok ? 'OAuth token renewed. Workspace identity and read access verified.' : `${response.code}: ${response.errors.join(' ')}`); setWarnings(response.warnings); await refresh(); }
    catch { setMessage('The refresh result is unknown. Reauthorize this workspace before using it again.'); } finally { actionLock.current=false;setBusy(null); }
  }
  function openConnection(workspace?: WorkspaceView) { setFailure(null); setDialog({ workspace }); }
  async function submit(label: string, token: string,environment:WorkspaceEnvironmentId,expectedName?:string,role?:'source'|'target') {
    if(actionLock.current)return;actionLock.current=true;setBusy(dialog?.workspace?.id ?? 'connect'); setFailure(null); setMessage(null); setWarnings([]);
    try {
      const response = dialog?.workspace
        ? await reauthorizeWorkspace({ workspace_id: dialog.workspace.id, token, environment,expected_workspace_name:expectedName,access_role:role })
        : await connectWorkspace({ label, token, environment,expected_workspace_name:expectedName,access_role:role });
      if (response.ok) {
        setDialog(null);
        setMessage(dialog?.workspace ? 'Workspace reauthorized. Identity and read access verified.' : 'Workspace connected. Identity and read access verified.');
        setWarnings(response.warnings);
        await refresh();
      } else {
        setFailure(`${response.code}: ${response.errors.join(' ')}`);
        if (response.code === 'CREDENTIAL_STATE_UNCERTAIN') await refresh();
      }
    } catch { setFailure('The backend response was not received. Restart DeskPet LV999 and refresh before retrying; the save result is unknown.'); }
    finally { actionLock.current=false;setBusy(null); }
  }
  const visible=data.workspaces.filter(w=>[w.label,w.verified_name,w.id,w.environment,w.status].join(' ').toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  return <><p className="notice">连接 → 验证身份 → 浏览已共享页面 → 设置项目路由。生产工作区默认只读；Vibecode 来源始终只读。内容写入请到 Content 单独开启。</p><div className="section-toolbar">
    <button disabled={busy !== null} onClick={() => setOAuth({})}>Connect with Notion</button>
    <button className="primary" disabled={busy !== null || !data.capabilities.connect_in_gui} onClick={() => openConnection()}>Connect workspace</button></div>
    <label className="form-field">筛选工作区<input aria-label="Filter workspaces" type="search" value={filter} placeholder="名称、ID、状态" onChange={e=>setFilter(e.target.value)}/></label>
    <p className="field-hint">{visible.length} / {data.workspaces.length} 个连接 · {data.workspaces.filter(w=>w.write_enabled).length} 个已开启内容写入</p>
    {message ? <p role="status" className="notice">{message}</p> : null}
    {warnings.map(warning => <p className="notice" key={warning}>{warning}</p>)}
    {data.workspaces.length ? <div className="workspace-list">{visible.map(w => <section key={w.id} className="workspace">
      <div className="list-row"><h2>{w.label}</h2><Status value={w.status} /></div>
      <dl><dt>Notion workspace</dt><dd>{w.verified_name ?? 'Not verified'}</dd><dt>Workspace ID</dt><dd className="mono">{w.id}</dd>
        <dt>Environment</dt><dd>{w.access_role==='source'?'Read-only source':w.environment==='production'?'Production target':'Test'} · {w.write_enabled?'general writes enabled':'general content read-only'}{w.board_append_projects?.length?` · message-board append: ${w.board_append_projects.join(', ')}`:''}</dd><dt>Last verification</dt><dd>{w.checked_at ? new Date(w.checked_at).toLocaleString() : 'Never'}</dd>
        <dt>Read-access check</dt><dd>{w.read_access ? `${w.read_access.sampled_objects} shared objects in the first search batch${w.read_access.has_more ? ' · more available' : ''}. Checked ${new Date(w.read_access.checked_at).toLocaleString()}.` : 'Not verified. Use Verify connection to check identity and read access.'}</dd></dl>
      {w.read_access?.sampled_objects === 0 ? <p className="hint">No shared objects were found at the last connection check. Share a test root page with this connection; search indexing may take time. This is not a full workspace inventory.</p> : null}
      {w.message ? <p className="notice">{w.code}: {w.message}</p> : null}
      <div className="workspace-actions"><button onClick={() => void verify(w.id)} disabled={busy !== null}>{busy === w.id ? 'Checking…' : 'Verify connection'}</button>
        <button onClick={() => w.auth_kind === 'oauth' ? setOAuth({ workspace: w }) : openConnection(w)} disabled={busy !== null}>Reauthorize</button>
        {w.auth_kind !== 'oauth' ? <button disabled={busy !== null} onClick={() => setOAuth({ workspace: w })}>Switch to OAuth</button> : null}
        {w.auth_kind === 'oauth' ? <button disabled={busy !== null} onClick={() => void renew(w.id)}>Refresh OAuth token</button> : null}
        
        <button disabled={busy !== null || !data.capabilities.browse_pages} onClick={() => setBrowsing(browsing === w.id ? null : w.id)}>{browsing === w.id ? 'Hide pages' : 'Browse pages'}</button></div>
      {browsing === w.id ? <PageBrowser key={w.id} workspaceId={w.id} onStateChange={refresh} /> : null}
    </section>)}</div> : <EmptyState title="No Workspaces configured">Authorize a production target or test Workspace. Production targets start read-only; Vibecode and Honour remain protected.</EmptyState>}
    {data.workspaces.length&&!visible.length?<p role="status">没有匹配的工作区。请清空或修改筛选。</p>:null}
    {dialog ? <WorkspaceConnectionDialog key={dialog.workspace?.id??'new'} workspace={dialog.workspace} busy={busy !== null} failure={failure} onClose={() => setDialog(null)} onSubmit={submit} /> : null}
    {oauth ? <NotionOAuthDialog workspace={oauth.workspace} onClose={() => setOAuth(null)} onConnected={refresh} /> : null}
  </>;
}
