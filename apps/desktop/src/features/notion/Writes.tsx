import { useEffect, useRef, useState } from 'react';
import type { Mutation, MutationPlan, MutationResult, PendingChanges } from '../../../../../packages/contracts/src/content.js';
import { ContentOperation, needsApproval } from '../../../../../packages/contracts/src/content.js';
import type { Snapshot } from '../../../../../packages/contracts/src/index.js';
import { approveMutation, executeMutation, mutationStatus, pendingMutations, prepareMutation } from '../../ipc/backend.js';
import { dateTime, problem } from './labels.js';
import { operationName, operationState } from './contentRules.js';

type Review = { plan:MutationPlan; request?:Mutation };
type Owner = (result: MutationResult)=>void;
type Context = { target:Mutation['target'] | null; permitted:boolean; data:Snapshot; refresh:()=>Promise<void> };
export type Write = (operation:unknown, after?:Owner, preview?:boolean)=>Promise<void>;

/** Keep the exact payload in memory through an uncertain response. Checking
 * status must never submit an unrecorded write as a new request. */
export function useWrites({ target, permitted, data, refresh }:Context) {
  const [pending,setPending]=useState<Mutation|null>(null);
  const [review,setReview]=useState<Review|null>(null);
  const [approval,setApproval]=useState('');
  const [busy,setBusy]=useState(false);
  const [failure,setFailure]=useState('');
  const [result,setResult]=useState<MutationResult|null>(null);
  const [generation,advance]=useState(0);
  const dialog=useRef<HTMLDialogElement>(null);
  const lock=useRef(false);
  const completion=useRef<Owner | undefined>(undefined);
  useEffect(()=>{
    const el=dialog.current;
    if(review) el?.showModal(); else el?.close();
  },[review]);
  function finish(value:MutationResult) {
    setResult(value); setPending(null); setReview(null); setFailure(''); advance(n=>n+1);
    completion.current?.(value);
    completion.current=undefined;
    void refresh();
  }
  function reset() {
    setReview(null);setPending(null);setApproval('');setFailure('');setResult(null);completion.current=undefined;
  }
  async function send(request:Mutation, accepted?:{plan_id:string;plan_hash:string}) {
    setPending(request);setReview(null);
    try {
      const reply=await executeMutation({...request,...(accepted?{approval:accepted}:{})});
      if(reply.ok && reply.data?.readback_verified) {finish(reply.data);return;}
      const uncertain=['MUTATION_OUTCOME_UNKNOWN','READBACK_FAILED'].includes(reply.code);
      setFailure(reply.ok ? '暂未取得回读确认。' : problem(reply));
      if(!uncertain && !reply.ok) setPending(null);
    } catch {setFailure('响应中断，结果未知。请用原编号核对，避免重复提交。');}
  }
  const run: Write = async (operation, after, preview=false)=>{
    if(lock.current || pending || !target || !permitted) return;
    const parsed=ContentOperation.safeParse(operation);
    if(!parsed.success) {setFailure('操作字段或长度无效，请检查页面和数据类型。');return;}
    const request:Mutation={target,operation:parsed.data,idempotency_key:crypto.randomUUID()};
    lock.current=true;setBusy(true);reset();completion.current=after;
    try {
      if(!preview && !needsApproval(parsed.data.kind)) {await send(request);return;}
      const r=await prepareMutation(request);
      if(!r.ok || !r.data){setFailure(problem(r));return;}
      setReview({plan:r.data,request});
    } catch {setFailure('无法取得预览，尚未发出写入。');}
    finally {lock.current=false;setBusy(false);}
  };
  async function confirm() {
    if(!review || lock.current || (review.request && (!permitted || !target ||
      JSON.stringify(review.request.target)!==JSON.stringify(target)))) return;
    lock.current=true;setBusy(true);setFailure('');
    try {
      if(!review.plan.destructive && review.request) {await send(review.request);return;}
      const accepted=await approveMutation(review.plan);
      if(!accepted.ok || !accepted.data) {setFailure(problem(accepted));return;}
      if(review.request) await send(review.request,accepted.data);
      else {setApproval(JSON.stringify(accepted.data));advance(n=>n+1);}
    } catch {setFailure('审批结果未知，请先核对请求状态。');}
    finally {lock.current=false;setBusy(false);}
  }
  async function recheck() {
    if(!pending || lock.current) return;
    lock.current=true; setBusy(true);setFailure('');
    try {
      const r=await mutationStatus(pending.idempotency_key);
      if(!r.ok || !r.data) {setFailure('未查到已登记的结果。请在 Notion 核对，未重复提交。');return;}
      if(r.data.state==='APPLIED' && r.data.result?.readback_verified) finish(r.data.result);
      else if(r.data.state==='UNVERIFIED' && r.data.result) await send(pending);
      else {
        setFailure('当前状态：'+(operationState[r.data.state]??r.data.state)+'。未重复提交。');
        if(['FAILED','FAILED_REVIEWED'].includes(r.data.state))setPending(null);
      }
    } catch {setFailure('暂时无法查询此编号，未发出新写入。');}
    finally {lock.current=false;setBusy(false);}
  }
  const plan=review?.plan;
  const blocked=!!review?.request && (!permitted || !target || JSON.stringify(review.request.target)!==JSON.stringify(target));
  const feedback=<>
    {(pending||review||busy) && <span hidden data-preserve="true" data-notion-dirty="true"/>}
    {busy && <p role="status" className="notice">正在核对目标和操作结果…</p>}
    {failure && !review && <p role="alert" className="form-error">{failure}</p>}
    {pending && !busy && <div className="n-card n-warning">
      <p>{operationName[pending.operation.kind]} · 原请求编号 <code>{pending.idempotency_key}</code></p>
      <button onClick={()=>void recheck()}>核对原请求</button>
      <p className="field-hint">只查询已登记的操作或重新回读。未确认之前不会再次发送内容。</p>
    </div>}
    {result && <details className="notice"><summary>{operationName[result.kind]}成功，已回读验证</summary>
      <pre className="content-json">{JSON.stringify(result,null,2)}</pre></details>}
    <dialog ref={dialog} className="connection-dialog n-modal" aria-labelledby="mutation-review-title"
      onCancel={e=>{e.preventDefault();if(!busy)reset();}}>
      {plan && <>
        <h2 id="mutation-review-title">{review?.request ? '确认变更' : '审批客户端请求'}</h2>
        <p><strong>{operationName[plan.operation]}</strong> · {plan.title}</p>
        <dl><dt>工作区</dt><dd>{data.workspaces.find(w=>w.id===plan.workspace_id)?.label} <span className="mono">{plan.workspace_id}</span></dd>
          {plan.project_key && <><dt>项目标识</dt><dd>{plan.project_key}</dd></>}
          <dt>目标 ID</dt><dd className="mono">{plan.resource_id}</dd>
          <dt>版本</dt><dd>{plan.version??'无'}</dd><dt>预览有效期至</dt><dd>{dateTime(plan.expires_at)}</dd>
        </dl>
        <p className="n-sub">{plan.operation==='trash_page' ? '该页面及其子内容将移入 Notion 回收站。'
          : plan.operation==='restore_page' ? '此页面将从回收站恢复。'
          : plan.operation==='delete_block' ? '此内容块及其子内容将从当前页面移除。'
          : plan.operation==='update_data_source' ? '将修改数据源结构。请核对下面的字段。' : '将对上述目标执行所选操作。'}</p>
        {plan.operation==='update_data_source' && <p>{plan.summary}</p>}
        {review?.request && !plan.destructive && <details><summary>核对请求详情</summary>
          <pre className="content-json">{JSON.stringify(review.request.operation,(key,value)=>key==='base64'?'（附件内容已隐藏）':value,2)}</pre></details>}
        {plan.destructive && <p className="notice">只批准这一个目标和当前版本，审批过期或使用后失效。</p>}
        {approval && <label className="form-field">交给原请求方的审批引用<textarea readOnly value={approval}/></label>}
        {blocked && <p role="alert" className="form-error">目标或写入权限已经变化，请取消并重新选择。</p>}
        {failure && <p role="alert" className="form-error">{failure}</p>}
        <div className="dialog-actions"><button disabled={busy} onClick={reset}>{approval?'关闭':'取消'}</button>
          {!approval && <button className="primary" disabled={busy||blocked} onClick={()=>void confirm()}>{review?.request?'确认'+operationName[plan.operation]:'批准此请求'}</button>}</div>
      </>}
    </dialog>
  </>;
  return { run, busy, locked:busy||!!pending||!!review, feedback, reset, generation,
    inspect:(plan:MutationPlan)=>{if(!lock.current && !pending){reset();setReview({plan});}} };
}

export function WriteHistory({ data, inspect, generation }: {
  data:Snapshot; inspect:(plan:MutationPlan)=>void; generation:number;
}) {
  const [entries,setEntries]=useState<PendingChanges>();
  const [error,setError]=useState('');
  const [revision,reload]=useState(0);
  useEffect(()=>{
    let alive=true;setError('');setEntries(undefined);
    void pendingMutations().then(r=>{
      if(!alive)return;
      if(r.ok && r.data)setEntries(r.data);else setError(problem(r));
    }).catch(()=>{if(alive)setError('暂时无法读取审批记录。');});
    return ()=>{alive=false;};
  },[generation,revision]);
  const label=(id:string)=>data.workspaces.find(w=>w.id===id)?.label ?? id;
  return <section className="n-card">
    <div className="n-row"><h2>全部工作区的审批与结果</h2><button onClick={()=>reload(n=>n+1)}>刷新记录</button></div>
    {error && <p role="alert">{error}</p>}
    {!entries && !error && <p role="status">正在读取…</p>}
    {entries && <>
      <h3>待核对的变更</h3>
      {!entries.plans.length && <p>没有待审批的变更。</p>}
      {entries.plans.map(p=><div className="n-row n-item" key={p.id}>
        <div><strong>{p.title || operationName[p.operation]}</strong><p className="n-sub">{label(p.workspace_id)} · {operationName[p.operation]} · {p.actor} · {dateTime(p.expires_at)} 到期</p></div>
        {p.approved_until && p.approved_until>Date.now()?<span className="n-pill ok">已批准</span>:
          p.actor==='human'?<span className="n-pill">本机预览</span>:<button onClick={()=>inspect(p)}>核对并审批</button>}
      </div>)}
      <h3>最近写入</h3>
      {!entries.operations.length && <p>暂无写入记录。</p>}
      {entries.operations.map(op=><details className="n-details" key={op.actor+op.retry_key}>
        <summary>{label(op.workspace_id)} · {operationName[op.kind]} · {operationState[op.state]??op.state}</summary>
        <p>{op.actor} · {dateTime(op.updated_at)} · {op.error_code??op.state}</p><code>{op.retry_key}</code>
      </details>)}
    </>}
  </section>;
}
