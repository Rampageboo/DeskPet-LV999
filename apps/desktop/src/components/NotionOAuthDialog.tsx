import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { OAuthStatus, WorkspaceView } from '../../../../packages/contracts/src/index.js';
import { oauthStatus, configureOAuth, startOAuth, cancelOAuth, openNotionAuthorization } from '../ipc/backend.js';
import { problem, warning } from '../features/notion/labels.js';
import { useWorkspaceTarget } from './WorkspaceFields.js';

export function NotionOAuthDialog({ workspace, onClose, onConnected }: {
  workspace?: WorkspaceView; onClose: () => void; onConnected: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<OAuthStatus | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [url, setUrl] = useState('');
  const [retry, setRetry] = useState(0);
  const lock = useRef(false), revision = useRef(0), awaiting = useRef(false);
  const connected = useRef(onConnected);
  connected.current = onConnected;
  const { fields, role, environment, consent } = useWorkspaceTarget(workspace);
  const active = status?.phase === 'awaiting' || status?.phase === 'exchanging';

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  // The callback listener only exists while authorizing. Never wake a
  // healthy idle service every 1.5 seconds for an open setup form.
  useEffect(() => {
    let alive = true, timer: number | undefined;
    async function check() {
      const version = revision.current;
      try {
        const reply = await oauthStatus();
        if (!alive || version !== revision.current) return;
        if (!reply.ok || !reply.data) {setFailure(problem(reply));return;}
        const next = reply.data;
        setStatus(next);
        if (next.phase === 'awaiting' || next.phase === 'exchanging') {
          awaiting.current = true;
          timer = window.setTimeout(check, 1500);
        } else {
          if (next.phase === 'complete' && awaiting.current) await connected.current();
          awaiting.current = false;
          setUrl('');
        }
      } catch {
        if (alive && version === revision.current) setFailure('无法读取授权状态，请重新检查。');
      }
    }
    void check();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [retry]);

  function start() {
    if (lock.current) return false;
    lock.current = true;
    revision.current++;
    setBusy(true); setFailure('');
    return true;
  }
  function done() { lock.current = false; setBusy(false); }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!start()) return;
    const form = event.currentTarget;
    const clientId = (form.elements.namedItem('oauth_client_id') as HTMLInputElement).value.trim();
    const field = form.elements.namedItem('oauth_client_secret') as HTMLInputElement;
    const secret = field.value;
    field.value = '';
    try {
      const reply = await configureOAuth({client_id:clientId,...(secret.trim()?{client_secret:secret}:{})});
      if (reply.ok) { setStatus(reply.data); setEditing(false); }
      else setFailure(problem(reply));
    } catch { setFailure('无法确认配置是否保存，请先重新检查。'); }
    finally { done(); }
  }
  async function authorize(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active || !start()) return;
    const form = new FormData(event.currentTarget);
    try {
      const reply = await startOAuth({label:String(form.get('oauth_label') ?? '').trim(),environment,access_role:role,
        ...(environment==='production'?{expected_workspace_name:String(form.get('expected_workspace_name') ?? '').trim()}:{}),
        ...(workspace?{workspace_id:workspace.id}:{})});
      if (!reply.ok || !reply.data) {setFailure(problem(reply));return;}
      const link = reply.data.authorization_url;
      setUrl(link);
      awaiting.current = true;
      setStatus(old => old ? {...old, phase:'awaiting', outcome:null} : old);
      await openNotionAuthorization(link);
    } catch { setFailure('未能确认浏览器授权，请检查状态或重新打开授权页面。'); }
    finally { done(); setRetry(n=>n+1); }
  }
  async function close() {
    if (lock.current || status?.phase === 'exchanging') return;
    if (active) {
      if (!start()) return;
      try {
        const reply = await cancelOAuth();
        if (!reply.ok) {setFailure(problem(reply));setRetry(n=>n+1);return;}
      } catch {setFailure('取消结果未知，请重新检查授权状态。');setRetry(n=>n+1);return;}
      finally {done();}
    }
    onClose();
  }
  return <dialog ref={dialog} className="connection-dialog n-modal" aria-labelledby="oauth-title"
    onCancel={event=>{event.preventDefault();void close();}}>
    <h2 id="oauth-title">{workspace ? '重新授权 · '+workspace.label : '通过 Notion 授权'}</h2>
    {!status && !failure && <p role="status">正在读取授权设置…</p>}
    {status && <>
      <p>在浏览器中核对工作区并选择共享页面。等待期间请保持 DeskPet 运行。</p>
      {!status.configured || editing ? <form onSubmit={save} autoComplete="off" className="oauth-settings">
        <p className="field-hint">将此回调地址填入 Notion 开发者设置</p>
        <p className="mono oauth-callback">{status.redirect_uri}</p>
        <label className="form-field">OAuth 客户端 ID<input name="oauth_client_id" required defaultValue={status.client_id ?? ''} disabled={busy||active}/></label>
        <label className="form-field">OAuth 客户端密钥<input name="oauth_client_secret" type="password" required={!status.configured}
          maxLength={500} autoComplete="off" spellCheck={false} data-lpignore="true" data-1p-ignore="true" disabled={busy||active}/></label>
        <p className="field-hint">密钥保存到 Windows 凭据管理器。保留同一客户端的原密钥时可留空。</p>
        <div className="workspace-actions"><button type="submit" disabled={busy||active}>保存授权设置</button>
          {editing && <button type="button" disabled={busy} onClick={()=>setEditing(false)}>取消修改</button>}</div>
      </form> : <div className="n-row"><span className="n-pill ok">OAuth 应用已配置</span>
        <button disabled={busy||active} onClick={()=>setEditing(true)}>配置授权应用</button></div>}
      {status.configured && !editing && !active && <form onSubmit={authorize} autoComplete="off">
        <fieldset className="n-fields" disabled={busy}>
          {fields}
          {!workspace && <label className="form-field">本地显示名称（可选）<input name="oauth_label" maxLength={80} placeholder="默认使用工作区名称"/></label>}
          {role==='source' && <p className="field-hint">Notion 授权页可能列出更广的权限，本应用仍只读。</p>}
          <label key={consent} className="test-confirm"><input name="oauth_test_confirm" type="checkbox" required/>{consent}</label>
          <button className="primary" type="submit">在浏览器中授权</button>
        </fieldset>
      </form>}
      {status.phase==='awaiting' && <p role="status">正在等待浏览器确认，授权请求 10 分钟后失效。</p>}
      {status.phase==='exchanging' && <p role="status">正在核对工作区身份和读取权限并保存凭据…</p>}
      {status.phase==='complete' && <p className="notice" role="status">最近授权成功 · {status.outcome?.data?.label}</p>}
      {status.outcome?.warnings.map(w=><p className="notice" key={w}>{warning(w)}</p>)}
      {status.phase==='failed' && <p role="alert" className="form-error">{status.outcome ? problem(status.outcome) : '授权未完成。'}</p>}
      {['cancelled','expired'].includes(status.phase) && <p role="status">上一次授权已取消或过期，可以重新发起。</p>}
    </>}
    {failure && <div role="alert" className="form-error">{failure} <button disabled={busy} onClick={()=>{setFailure('');setRetry(n=>n+1);}}>重新检查</button></div>}
    <div className="dialog-actions">
      {url && status?.phase==='awaiting' && <button disabled={busy} onClick={()=>void openNotionAuthorization(url).catch(()=>setFailure('无法打开浏览器。'))}>重新打开授权页</button>}
      <button disabled={busy || status?.phase==='exchanging'} onClick={()=>void close()}>{active ? '取消授权' : '关闭'}</button>
    </div>
  </dialog>;
}
