import { useEffect, useRef, useState } from 'react';
import type { ClientKind, ClientView, GeneratedConfig, Snapshot } from '../../../../packages/contracts/src/index.js';
import { detectClients, generateClientConfig, testClient,previewClientConfig,applyClientConfig,type ClientConfigPreview } from '../ipc/backend.js';

export function AIClients({ data }: { data: Snapshot }) {
  const actionLock=useRef(false),currentPermissions=useRef('');
  const [clients, setClients] = useState<ClientView[]>(data.clients);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [config, setConfig] = useState<GeneratedConfig | null>(null);
  const [copyMessage, setCopyMessage] = useState('');
  const [writes,setWrites]=useState<Record<ClientKind,string[]>>({claude:[],codex:[]});
  const [reads,setReads]=useState<Record<ClientKind,string[]>>({claude:data.workspaces.filter(w=>w.environment==='test').map(w=>w.id),codex:data.workspaces.filter(w=>w.environment==='test').map(w=>w.id)});
  const [preview,setPreview]=useState<ClientConfigPreview|null>(null);
  const [boardProjects,setBoardProjects]=useState<Record<ClientKind,string[]>>({claude:[],codex:[]}),[boardsOnly,setBoardsOnly]=useState({claude:false,codex:false});
  const permissionSignature=data.workspaces.map(w=>`${w.id}/${w.write_enabled}`).join('|')+';'+data.projects.map(p=>`${p.project_key}/${p.revision}`).join('|');
  currentPermissions.current=permissionSignature;
  useEffect(()=>{setConfig(null);setPreview(null);setCopyMessage('');setReads(old=>Object.fromEntries(Object.entries(old).map(([client,ids])=>[client,ids.filter(id=>data.workspaces.some(w=>w.id===id))])) as Record<ClientKind,string[]>);setWrites(old=>Object.fromEntries(Object.entries(old).map(([client,ids])=>[client,ids.filter(id=>data.workspaces.some(w=>w.id===id&&w.write_enabled&&w.access_role!=='source'))])) as Record<ClientKind,string[]>);setBoardProjects(old=>Object.fromEntries(Object.entries(old).map(([client,keys])=>[client,keys.filter(key=>data.projects.some(p=>p.project_key===key))])) as Record<ClientKind,string[]>);},[permissionSignature]);
  async function detect() {
    if(actionLock.current)return;actionLock.current=true;setBusy('detect'); setFailure(null);
    try { const response = await detectClients(); if (response.ok) setClients(response.data!); else setFailure(response.errors.join(' ')); }
    catch { setFailure('Backend unavailable. Client configuration could not be detected.'); } finally { actionLock.current=false;setBusy(null); }
  }
  useEffect(() => { void detect(); }, []);
  async function generate(client: ClientKind) {
    if(actionLock.current)return;actionLock.current=true;setBusy(client); setFailure(null); setCopyMessage('');setConfig(null);setPreview(null);const signature=currentPermissions.current;
    try { const response = await generateClientConfig(client, writes[client],reads[client],boardProjects[client],boardsOnly[client]); if(signature!==currentPermissions.current){setFailure('工作区或项目权限已变化，请重新生成配置。');return;}if (response.ok) setConfig(response.data!); else setFailure(response.errors.join(' ')); }
    catch { setFailure('Configuration generation failed. No client file was changed.'); } finally { actionLock.current=false;setBusy(null); }
  }
  async function test(client: ClientKind, kind: 'native' | 'sdk') {
    if(actionLock.current)return;actionLock.current=true;setBusy(client); setFailure(null);
    try {
      const response = await testClient(client, kind, writes[client],reads[client],boardProjects[client],boardsOnly[client]);
      if (response.data) setClients(previous => previous.map(item => item.id === client ? response.data! : item));
      if (!response.ok) setFailure(response.errors.join(' '));
    } catch { setFailure('Handshake response unavailable. No connection success is assumed.'); } finally { actionLock.current=false;setBusy(null); }
  }
  return <>
    {(config || preview || (busy && busy !== 'detect')) && <span hidden data-preserve="true" />}
    <p className="notice">先检测客户端，再选择最小权限并生成配置。仅需共享留言时可选择留言板专用配置。预览后才会应用到本机；应用前关闭客户端，完成后重新加载。</p>
    {!data.workspaces.length?<p className="hint">尚无 Notion 工作区。先在 Workspaces 连接工作区，再分配 AI 读取与写入权限。</p>:null}
    <div className="section-toolbar">
      <button disabled={busy !== null} onClick={() => void detect()}>Detect clients</button></div>
    {failure ? <p role="alert" className="form-error">{failure}</p> : null}
    {busy ? <p role="status">Checking local client integration…</p> : null}
    {clients.map(client => <section className="client-config" key={client.id} aria-label={`${client.name} integration`}>
      <div className="list-row"><h2>{client.name}</h2><strong>{client.status}</strong></div>
      <dl><dt>Installed version</dt><dd>{client.version ?? 'Not detected'}</dd><dt>CLI path</dt><dd className="mono">{client.executable ?? 'Not found on PATH'}</dd>
        <dt>User configuration</dt><dd className="mono">{client.config_path}</dd><dt>LV999 entry</dt><dd>{client.config_state}</dd></dl>
      {client.status==='Degraded'?<p className="notice">{client.detail}</p>:null}
      <fieldset className="permission-group" disabled={busy!==null}><legend>Notion project message boards</legend><p className="field-hint">{boardProjects[client.id].length} 个项目留言板 · {boardsOnly[client.id]?'仅启用留言板的三个工具':'同时使用下方通用内容权限'}。请先在 Project Routing 配置对应留言板。</p>
        <label className="test-confirm"><input type="checkbox" checked={boardsOnly[client.id]} onChange={e=>{setBoardsOnly(old=>({...old,[client.id]:e.target.checked}));setConfig(null);setPreview(null);setCopyMessage('');}}/>Message-board-only profile (three tools; no automatic turns)</label>
        {data.projects.map(project=><label className="test-confirm" key={project.project_key}><input type="checkbox" checked={boardProjects[client.id].includes(project.project_key)} onChange={e=>{setBoardProjects(old=>({...old,[client.id]:e.target.checked?[...old[client.id],project.project_key]:old[client.id].filter(key=>key!==project.project_key)}));setConfig(null);setPreview(null);setCopyMessage('');}}/>{project.project_key} · {project.name}</label>)}
      </fieldset>
      <fieldset className="permission-group" disabled={busy!==null||boardsOnly[client.id]}><legend>Notion read access in the generated configuration</legend>
        {data.workspaces.map(workspace=><label className="test-confirm" key={workspace.id}><input type="checkbox" checked={reads[client.id].includes(workspace.id)} onChange={event=>{setReads(previous=>({...previous,[client.id]:event.target.checked?[...previous[client.id],workspace.id]:previous[client.id].filter(id=>id!==workspace.id)}));if(!event.target.checked)setWrites(previous=>({...previous,[client.id]:previous[client.id].filter(id=>id!==workspace.id)}));setConfig(null);setPreview(null);setCopyMessage('');}}/>{workspace.label} · {workspace.access_role==='source'?'Read-only source':workspace.environment==='production'?'Production target':'Test'}</label>)}
      </fieldset>
      <fieldset className="permission-group" disabled={busy!==null||boardsOnly[client.id]}><legend>Notion write access in the generated configuration (opt-in)</legend>
        {data.workspaces.map(workspace=><label className="test-confirm" key={workspace.id}><input type="checkbox" disabled={workspace.access_role==='source'||!workspace.write_enabled||!reads[client.id].includes(workspace.id)} checked={writes[client.id].includes(workspace.id)} onChange={event=>{setWrites(previous=>({...previous,[client.id]:event.target.checked?[...previous[client.id],workspace.id]:previous[client.id].filter(id=>id!==workspace.id)}));setConfig(null);setPreview(null);setCopyMessage('');}}/>{workspace.label}{!workspace.write_enabled?' · enable Workspace writes on Content first':!reads[client.id].includes(workspace.id)?' · select read access first':''}</label>)}
      </fieldset>
      <div className="workspace-actions"><button disabled={busy !== null} onClick={() => void generate(client.id)}>Generate configuration</button>
        <button disabled={busy !== null} onClick={() => void test(client.id, 'sdk')}>Test LV999 transport</button>
        <button disabled={busy !== null || !client.executable} onClick={() => void test(client.id, 'native')}>Test native client</button></div>
      <p className="field-hint">{boardsOnly[client.id]?'当前仅启用留言板工具，通用内容权限不生效。':`当前配置：${reads[client.id].length} 个可读工作区 · ${writes[client.id].length} 个可写工作区。`}变更权限后请重新测试与生成配置。</p>
      {client.handshake ? <div className="notice" role="status"><strong>{client.handshake.ok ? 'Handshake passed' : 'Handshake not confirmed'} · {client.handshake.kind === 'native' ? 'Installed client / isolated profile' : 'LV999 SDK transport'}</strong>
        <small>{new Date(client.handshake.checked_at).toLocaleString()} · {client.handshake.tool_count} tools · 最近一次测试结果</small></div> : null}
    </section>)}
    {config ? <section className="generated-config" aria-label="Generated client configuration"><h2>{config.client === 'claude' ? 'Claude Code' : 'Codex'} configuration · {config.format}</h2>
      <p>Apply only the LV999 entry to <span className="mono">{config.config_path}</span>, or copy it for a manual merge. Close the native client before applying; restart/reload it afterwards. Existing files are backed up and unrelated settings are preserved.</p>
      <textarea aria-label="Generated configuration" readOnly value={config.text} spellCheck={false} rows={10} />
      <button onClick={() => {
        if (!navigator.clipboard) { setCopyMessage('Copy unavailable. Select the text above.'); return; }
        void navigator.clipboard.writeText(config.text).then(() => setCopyMessage('Configuration copied.'), () => setCopyMessage('Copy unavailable. Select the text above.'));
      }}>Copy configuration</button>
      <button disabled={busy!==null} onClick={async()=>{if(actionLock.current)return;actionLock.current=true;setBusy(config.client);setFailure(null);setPreview(null);const signature=currentPermissions.current;try{const response=await previewClientConfig(config);if(signature!==currentPermissions.current){setFailure('权限已变化，请重新生成并预览。');return;}if(response.ok)setPreview(response.data!);else setFailure(response.errors.join(' '));}catch{setFailure('Configuration preview unavailable. No file was changed.');}finally{actionLock.current=false;setBusy(null);}}}>Preview application</button>
      {preview?<div className="notice"><p>{preview.replaces_existing_entry?'Replace the existing LV999 entry':'Add the LV999 entry'} · {preview.config_path}. {preview.backup_required?'A backup will be created.':'No existing file.'}</p><button disabled={busy!==null} onClick={async()=>{if(actionLock.current)return;actionLock.current=true;const planId=preview.plan_id;setPreview(null);setBusy(config.client);setFailure(null);try{const response=await applyClientConfig(planId);if(response.ok){setCopyMessage(`Configuration applied. Reload the native client.${response.data!.backup_path?' Backup: '+response.data!.backup_path:''}`);setPreview(null);actionLock.current=false;await detect();}else setFailure(response.errors.join(' '));}catch{setFailure('Application result unknown. Detect configuration before retrying.');}finally{actionLock.current=false;setBusy(null);}}}>Apply reviewed LV999 entry</button></div>:null}
      {copyMessage ? <p role="status">{copyMessage}</p> : null}
    </section> : null}
  </>;
}
