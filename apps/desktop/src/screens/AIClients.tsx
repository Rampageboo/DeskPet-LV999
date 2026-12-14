import { useEffect, useMemo, useRef, useState } from 'react';
import type { ClientKind, ClientPermissions, ClientView, GeneratedConfig, Snapshot } from '../../../../packages/contracts/src/index.js';
import type { Navigate } from '../console/pages.js';
import { detectClients, generateClientConfig, testClient, previewClientConfig, applyClientConfig, type ClientConfigPreview } from '../ipc/backend.js';
import { roleName, dateTime, problem } from '../features/notion/labels.js';
import { currentBoards, effective, emptyPermissions, scopeKey, toggleGrant, validPermissions } from '../features/notion/clientPermissions.js';

const configNames: Record<ClientView['config_state'],string> = {
  Unknown:'尚未检测', Missing:'没有 LV999 配置', Matching:'本机配置匹配', Different:'配置与当前版本不同', Invalid:'配置无法解析',
};
const clientNames:Record<ClientView['status'],string>={
  'Not tested':'尚未检测', 'Not installed':'未找到命令行程序', 'Not configured':'尚未配置', Configured:'已配置', Degraded:'需检查',
};

export function AIClients({data,navigate}:{data:Snapshot;navigate:Navigate}) {
  const [clients,setClients]=useState(data.clients);
  const [clientId,setClientId]=useState<ClientKind>('claude');
  const [drafts,setDrafts]=useState<Partial<Record<ClientKind,ClientPermissions>>>({});
  const [busy,setBusy]=useState('');
  const [failure,setFailure]=useState('');
  const [notice,setNotice]=useState('');
  const [generated,setGenerated]=useState<{value:GeneratedConfig;key:string}>();
  const [plan,setPlan]=useState<ClientConfigPreview>();
  const [applied,setApplied]=useState(false);
  const running=useRef(false), latest=useRef('');
  const client=clients.find(c=>c.id===clientId);
  const activeBoards=useMemo(()=>currentBoards(data,data.boards),[data]);
  const keys=useMemo(()=>new Set(activeBoards.map(b=>b.project_key)),[activeBoards]);
  const original=client?.configured_permissions??emptyPermissions();
  const draft=validPermissions(drafts[clientId]??original,data,keys);
  const scopes=effective(draft);
  const dirty=clients.some(c=>drafts[c.id] && scopeKey(drafts[c.id]!)!==scopeKey(c.configured_permissions??emptyPermissions()));
  const signature=JSON.stringify([clientId,scopeKey(scopes),data.workspaces.map(w=>[w.id,w.access_role,w.write_enabled]),
    data.projects.map(p=>[p.project_key,p.revision]),activeBoards.map(b=>[b.project_key,b.page_id,b.enabled])]);
  latest.current=signature;
  const config=generated?.key===signature?generated.value:undefined;
  const invalid=!!(scopes.boards_only && !scopes.board_project_keys.length);
  const unlocked=!busy && !invalid && data.capabilities.client_config;
  const handshake=client?.handshake;
  const stale=handshake && (!handshake.permissions || scopeKey(handshake.permissions)!==scopeKey(scopes));
  useEffect(()=>{
    setDrafts(old=>{
      const next={...old};
      for(const id of ['claude','codex'] as const) if(old[id])next[id]=validPermissions(old[id]!,data,keys);
      return next;
    });
  },[data,keys]);
  useEffect(()=>{setGenerated(undefined);setPlan(undefined);setApplied(false);},[signature]);
  function clear() {setGenerated(undefined);setPlan(undefined);setNotice('');setFailure('');setApplied(false);}
  function edit(patch:Partial<ClientPermissions>){
    clear();
    setDrafts(old=>({...old,[clientId]:validPermissions({...draft,...patch},data,keys)}));
  }
  async function run(label:string,fn:()=>Promise<void>){
    if(running.current)return;
    running.current=true;setBusy(label);setFailure('');setNotice('');
    try {await fn();}
    catch {setFailure('未收到操作结果。请先重新检测客户端和配置文件。');}
    finally {running.current=false;setBusy('');}
  }
  async function detect(){
    const r=await detectClients();
    if(r.ok && r.data)setClients(r.data);else setFailure(problem(r));
  }
  useEffect(()=>{if(data.clients.some(c=>!c.detected_at))void run('正在检测本机客户端…',detect);},[]);
  function current(){
    if(latest.current===signature)return true;
    setFailure('项目或权限已变化，请重新生成并核对配置。');return false;
  }
  function generate(){
    clear();
    void run('正在生成配置…',async()=>{
      const r=await generateClientConfig(clientId,scopes.write_workspace_ids,scopes.read_workspace_ids,scopes.board_project_keys,scopes.boards_only);
      if(!current())return;
      if(r.ok && r.data)setGenerated({key:signature,value:r.data});else setFailure(problem(r));
    });
  }
  function test(kind:'native'|'sdk'){
    void run(kind==='native'?'正在隔离配置中测试客户端…':'正在测试 MCP 通道…',async()=>{
      const r=await testClient(clientId,kind,scopes.write_workspace_ids,scopes.read_workspace_ids,scopes.board_project_keys,scopes.boards_only);
      if(r.data)setClients(old=>old.map(c=>c.id===clientId?r.data!:c));
      if(!r.ok)setFailure(problem(r));
    });
  }
  function preview(){
    if(!config)return;
    setPlan(undefined);
    void run('正在预览合并…',async()=>{
      const r=await previewClientConfig(config);
      if(!current())return;
      if(r.ok && r.data)setPlan(r.data);else setFailure('无法安全合并。请检查客户端文件格式，现有文件未改动。');
    });
  }
  function apply(){
    if(!plan || !config || !current())return;
    const reviewed=plan.plan_id;
    setPlan(undefined);
    void run('正在应用已核对的配置…',async()=>{
      const r=await applyClientConfig(reviewed);
      if(!r.ok || !r.data){setFailure('配置未确认写入。请关闭客户端并重新预览，保留已有备份。');return;}
      setApplied(true);
      setNotice('已应用 LV999 配置，请重新加载客户端。'+(r.data.backup_path?'备份位置：'+r.data.backup_path:''));
      setDrafts(old=>{const next={...old};delete next[clientId];return next;});
      await detect();
    });
  }
  if(!client)return <p role="status">暂时没有可配置的客户端。</p>;
  const removed=scopeKey(original)!==scopeKey(validPermissions(original,data,keys));
  return <>
    {(busy || plan || config) && <span hidden data-preserve="true"/>}
    {dirty && <span hidden data-notion-dirty="true"/>}
    <div className="n-row n-toolbar">
      <div role="group" className="n-chips" aria-label="选择客户端">{clients.map(c=>
        <button key={c.id} aria-pressed={clientId===c.id} disabled={!!busy} onClick={()=>{if(c.id!==clientId){clear();setClientId(c.id);}}}>{c.name}</button>)}</div>
      <button disabled={!!busy} onClick={()=>{clear();void run('正在检测本机客户端…',detect);}}>重新检测</button>
    </div>
    {busy && <p role="status" className="notice">{busy}</p>}
    {failure && <p role="alert" className="form-error">{failure}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    <section className="n-card n-client" aria-label={client.name+' 连接'}>
      <div className="n-row"><div className="n-line"><h2>{client.name}</h2>
        {client.version && <span className="n-sub">v{client.version}</span>}</div>
        <span className={'n-pill '+(client.status==='Configured'?'ok':'')}>{clientNames[client.status]}</span></div>
      <div className="n-metrics"><span>配置文件 <b>{configNames[client.config_state]}</b></span>
        <span>最近检测 <b>{client.detected_at?dateTime(client.detected_at):'无'}</b></span></div>
      <div className="workspace-actions">
        <button disabled={!unlocked} onClick={()=>test('sdk')}>测试 MCP 通道</button>
        <button disabled={!unlocked||!client.executable} onClick={()=>test('native')}>测试本机客户端</button>
      </div>
      <p className="n-sub">使用下方所选权限进行测试。通道测试不会启动模型对话，本机测试使用隔离配置。</p>
      {handshake && <p role="status" className={stale?'n-sub':'notice'}>
        {handshake.kind==='native'?'本机客户端':'MCP 通道'} · {stale?'权限已变化，需重新测试':handshake.ok?'握手通过':'未确认连接'}
        {' · '}{handshake.tool_count} 个工具 · {dateTime(handshake.checked_at)}</p>}
      <details className="n-details"><summary>程序和配置路径</summary>
        <dl><dt>命令行程序</dt><dd className="mono">{client.executable??'未找到'}</dd>
          <dt>用户配置</dt><dd className="mono">{client.config_path}</dd></dl>
      </details>
    </section>
    <section className="n-card" aria-label="访问权限">
      <div className="n-row"><h2>访问权限</h2><span className="n-sub">{scopes.read_workspace_ids.length} 个可读 · {scopes.write_workspace_ids.length} 个可写 · {scopes.board_project_keys.length} 个留言板</span></div>
      {removed && <p className="notice">现有配置包含当前不可用的授权，已从草稿中排除。应用前请核对。</p>}
      {!data.workspaces.length && <div className="inline-cta">连接工作区后可以分配权限。<button onClick={()=>navigate('Workspaces')}>前往工作区</button></div>}
      <fieldset className="n-fields" disabled={!!busy}>
        <label className="test-confirm"><input type="checkbox" checked={draft.boards_only} onChange={e=>edit({boards_only:e.target.checked})}/>
          仅使用项目留言板（3 个工具，关闭通用内容权限）</label>
        {!draft.boards_only && data.workspaces.map(w=>{
          const read=draft.read_workspace_ids.includes(w.id);
          const allowed=!!w.write_enabled && w.access_role!=='source';
          return <div className="n-row n-item" key={w.id}>
            <div><strong>{w.label}</strong><p className="n-sub">{roleName(w)} · {w.id.slice(0,8)}{!allowed && w.access_role!=='source'?' · 需先在「内容」开启写入':''}</p></div>
            <div className="n-line">
              <label className="n-inline"><input type="checkbox" aria-label={w.label+' 读取'} checked={read}
                onChange={()=>edit({read_workspace_ids:toggleGrant(draft.read_workspace_ids,w.id)})}/>读取</label>
              <label className="n-inline"><input type="checkbox" aria-label={w.label+' 写入'} disabled={!allowed||!read}
                checked={draft.write_workspace_ids.includes(w.id)} onChange={()=>edit({write_workspace_ids:toggleGrant(draft.write_workspace_ids,w.id)})}/>写入</label>
            </div>
          </div>;
        })}
        <details className="n-details" key={String(draft.boards_only)} open={draft.boards_only || undefined}>
          <summary>项目留言板 · {activeBoards.length} 个可选</summary>
          {!activeBoards.length && <p className="n-sub">请先在项目路由中配置留言板。路由不匹配的留言板不会列出。</p>}
          {activeBoards.map(b=><label className="test-confirm" key={b.project_key}>
            <input type="checkbox" checked={draft.board_project_keys.includes(b.project_key)}
              onChange={()=>edit({board_project_keys:toggleGrant(draft.board_project_keys,b.project_key)})}/>
            {b.project_key} · {data.projects.find(p=>p.project_key===b.project_key)?.name} · {b.enabled?'允许追加':'仅可读取'}</label>)}
        </details>
        <div className="workspace-actions n-item"><button className="primary" disabled={!unlocked} onClick={generate}>生成配置</button>
          {drafts[clientId] && <button onClick={()=>{clear();setDrafts(old=>({...old,[clientId]:undefined}));}}>还原草稿</button>}
        </div>
        {invalid && <p className="n-sub">请选择当前可用的留言板。</p>}
      </fieldset>
    </section>
    {config && !applied && <section className="n-card n-generated" aria-label="生成的客户端配置" ref={el=>{if(el&&!el.dataset.shown){el.dataset.shown='1';el.scrollIntoView({block:'nearest'});}}}>
      <h2>{client.name} · {config.format}</h2><p className="n-sub">生成和预览不会改动客户端文件。确认应用前请关闭对应客户端。</p>
      <textarea className="n-snippet" aria-label="生成的配置" readOnly value={config.text} spellCheck={false} rows={8}/>
      <div className="workspace-actions">
        <button disabled={!!busy} onClick={async()=>{try{await navigator.clipboard.writeText(config.text);setNotice('配置已复制。');}catch{setFailure('复制失败，请手动复制配置。');}}}>复制配置</button>
        <button className="primary" disabled={!!busy} onClick={preview}>预览合并</button>
      </div>
      {plan && <div className="n-review"><p>{plan.replaces_existing_entry?'替换原有 LV999 条目':'新增 LV999 条目'} · {plan.backup_required?'将先备份原文件':'将创建配置文件'}</p>
        <p className="mono">{plan.config_path}</p><button disabled={!!busy} onClick={apply}>确认应用到 {client.name}</button></div>}
    </section>}
  </>;
}
