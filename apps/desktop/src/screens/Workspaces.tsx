import { useRef, useState } from 'react';
import type { Snapshot, WorkspaceView,WorkspaceEnvironmentId } from '../../../../packages/contracts/src/index.js';
import { connectWorkspace, reauthorizeWorkspace, verifyWorkspace, refreshOAuth } from '../ipc/backend.js';
import type { Navigate } from '../console/pages.js';
import { dateTime, problem, roleName, statusName, warning } from '../features/notion/labels.js';
import { WorkspaceConnectionDialog } from '../components/WorkspaceConnectionDialog.js';
import { PageBrowser } from '../components/PageBrowser.js';
import { NotionOAuthDialog } from '../components/NotionOAuthDialog.js';
export function Workspaces({ data, refresh, navigate }: { data: Snapshot; refresh: () => Promise<void>; navigate: Navigate }) {
  const actionLock=useRef(false);
  const [filter,setFilter]=useState('');
  const [attention,setAttention]=useState(false);
  const [error,setError]=useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [dialog, setDialog] = useState<{ workspace?: WorkspaceView } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [oauth, setOAuth] = useState<{ workspace?: WorkspaceView } | null>(null);
  async function verify(id: string) {
    if(actionLock.current)return;actionLock.current=true;setBusy(id); setMessage(null); setError(false); setWarnings([]);
    try { const response = await verifyWorkspace(id); setError(!response.ok);setMessage(response.ok ? '工作区身份和读取权限已验证。' : problem(response)); setWarnings(response.warnings); await refresh(); }
    catch { setError(true); setMessage('暂时无法验证，请检查管理服务后重试。'); } finally { actionLock.current=false;setBusy(null); }
  }
  async function renew(id: string) {
    if(actionLock.current)return;actionLock.current=true;setBusy(id); setMessage(null); setError(false); setWarnings([]);
    try { const response = await refreshOAuth(id); setError(!response.ok);setMessage(response.ok ? 'OAuth 令牌已更新。工作区身份和读取权限已验证。' : problem(response)); setWarnings(response.warnings); await refresh(); }
    catch { setError(true); setMessage('令牌刷新结果未知。请重新验证或重新授权。'); } finally { actionLock.current=false;setBusy(null); }
  }
  function openConnection(workspace?: WorkspaceView) { setFailure(null); setDialog({ workspace }); }
  async function submit(label: string, token: string,environment:WorkspaceEnvironmentId,expectedName?:string,role?:'source'|'target') {
    if(actionLock.current)return;actionLock.current=true;setBusy(dialog?.workspace?.id ?? 'connect'); setFailure(null); setMessage(null); setError(false); setWarnings([]);
    try {
      const response = dialog?.workspace
        ? await reauthorizeWorkspace({ workspace_id: dialog.workspace.id, token, environment,expected_workspace_name:expectedName,access_role:role })
        : await connectWorkspace({ label, token, environment,expected_workspace_name:expectedName,access_role:role });
      if (response.ok) {
        setDialog(null); setAttention(false); setFilter('');
        setMessage(dialog?.workspace ? '已更新授权并验证读取权限。' : '已连接并验证读取权限。');
        setWarnings(response.warnings);
        await refresh();
      } else {
        setFailure(problem(response));
        if (response.code === 'CREDENTIAL_STATE_UNCERTAIN') await refresh();
      }
    } catch { setFailure('未收到保存结果。请先刷新工作区列表，确认连接状态后再重试。'); }
    finally { actionLock.current=false;setBusy(null); }
  }
  const total = data.workspaces.length;
  const issues = data.workspaces.filter(w => w.status !== 'Connected').length;
  const visible = data.workspaces.filter(w => (!attention || w.status !== 'Connected') &&
    [w.label, w.verified_name, w.id, w.environment, w.status, roleName(w), statusName[w.status]].join(' ').toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const connect = <div className="workspace-actions">
    <button className="primary" disabled={!!busy || !data.capabilities.connect_in_gui} onClick={() => openConnection()}>使用令牌连接</button>
    <button disabled={!!busy || !data.capabilities.connect_in_gui} onClick={() => setOAuth({})}>通过 Notion 授权</button>
  </div>;
  return <>
    {total ? <div className="n-row n-toolbar">
      <div className="n-chips" role="group" aria-label="连接状态">
        <button aria-pressed={!attention} onClick={() => setAttention(false)}>全部 {total}</button>
        <button aria-pressed={attention} onClick={() => setAttention(true)}>待处理 {issues}</button>
      </div>{connect}
    </div> : <section className="n-card n-intro">
      <h2>连接第一个工作区</h2>
      <p>已有内部集成令牌，可直接验证。使用 OAuth 应用时，在浏览器中授权并选择共享页面。</p>
      {connect}
      <ol className="n-steps"><li>验证工作区身份</li><li>查看共享页面</li><li>按需绑定项目</li></ol>
      <small>新连接默认只读。授予 AI 访问权限需在「AI 客户端」单独配置。</small>
    </section>}
    {!!total && <div className="find-toolbar">
      <input aria-label="筛选工作区" type="search" value={filter} placeholder="搜索名称、ID、环境或状态" onChange={e => setFilter(e.target.value)}/>
      <span role="status">{visible.length} / {total} 个工作区 · {data.workspaces.filter(w=>w.write_enabled && w.access_role!=='source').length} 个可写</span>
    </div>}
    {message && <p role={error?'alert':'status'} className={error?'form-error':'notice'}>{message}</p>}
    {warnings.map(w => <p className="notice" key={w}>{warning(w)}</p>)}
    <div className="workspace-list">{visible.map(w => {
      const source = w.access_role === 'source';
      const open = browsing === w.id;
      const projects = data.projects.filter(p => p.workspace_id === w.id);
      return <section key={w.id} className="workspace n-card" aria-label={w.label}>
        <div className="n-row">
          <div><h2>{w.label}</h2><p className="n-sub">{w.verified_name && w.verified_name !== w.label ? w.verified_name+' · ' : ''}{roleName(w)} · {w.auth_kind === 'oauth' ? 'OAuth' : '内部集成'}</p></div>
          <div className="n-pills"><span className={'n-pill '+(w.status==='Connected'?'ok':'warn')}>{statusName[w.status]}</span>
            <span className="n-pill">{source || !w.write_enabled ? '内容只读' : '已开启写入'}</span></div>
        </div>
        <div className="n-metrics">
          <span>项目 <b>{projects.length}</b></span>
          <span>首批共享对象 <b>{w.read_access ? w.read_access.sampled_objects+(w.read_access.has_more?'+':'') : '未检查'}</b></span>
          <span>验证时间 <b>{dateTime(w.checked_at)}</b></span>
        </div>
        {w.message && <p className="notice">{problem({code:w.code, errors:[w.message]})}</p>}
        {w.read_access?.sampled_objects === 0 && <p className="notice">暂未发现共享内容。请在 Notion 中把页面共享给当前连接，稍后重新验证。</p>}
        <div className="workspace-actions">
          <button className="primary" disabled={!!busy || !data.capabilities.browse_pages} aria-expanded={open}
            onClick={() => setBrowsing(open ? null : w.id)}>{open ? '收起共享页面' : '浏览共享页面'}</button>
          <button disabled={!!busy} onClick={() => navigate('Content',{workspaceId:w.id})}>打开内容</button>
          <button disabled={!!busy} onClick={() => void verify(w.id)}>{busy===w.id?'检查中…':'验证连接'}</button>
          {w.status!=='Connected' && <button disabled={!!busy} onClick={() => w.auth_kind==='oauth'?setOAuth({workspace:w}):openConnection(w)}>重新授权</button>}
        </div>
        <details className="n-details"><summary>连接详情与授权管理</summary>
          <dl><dt>工作区 ID</dt><dd className="mono">{w.id}</dd>
          <dt>上次读取检查</dt><dd>{dateTime(w.read_access?.checked_at)}</dd>
          <dt>允许留言的项目</dt><dd>{w.board_append_projects?.join('、') || '无'}</dd></dl>
          <div className="workspace-actions">
            {w.status==='Connected' && <button disabled={!!busy} onClick={() => w.auth_kind==='oauth'?setOAuth({workspace:w}):openConnection(w)}>重新授权</button>}
            {w.auth_kind==='oauth' ? <button disabled={!!busy} onClick={() => void renew(w.id)}>刷新 OAuth 令牌</button>
              : <button disabled={!!busy} onClick={() => setOAuth({workspace:w})}>改用 OAuth</button>}
            <button onClick={() => navigate('Logs',{workspaceId:w.id})}>查看工作区日志</button>
          </div>
        </details>
        {open && <PageBrowser key={w.id} workspaceId={w.id} onStateChange={refresh}
          onOpen={page => navigate('Content',{workspaceId:w.id,page})}
          onBind={!source && data.capabilities.routing ? page => navigate('Routing',{workspaceId:w.id,page}) : undefined}/>}
      </section>;
    })}</div>
    {total>0 && !visible.length && <div className="n-card n-intro"><p role="status">{attention&&!issues?'所有工作区均已验证。':'没有匹配的工作区。'}</p>
      <button onClick={() => {setFilter('');setAttention(false);}}>显示全部</button></div>}
    {dialog && <WorkspaceConnectionDialog key={dialog.workspace?.id??'new'} workspace={dialog.workspace} busy={busy !== null} failure={failure} onClose={() => setDialog(null)} onSubmit={submit} />}
    {oauth && <NotionOAuthDialog workspace={oauth.workspace} onClose={() => setOAuth(null)} onConnected={refresh} />}
  </>;
}
