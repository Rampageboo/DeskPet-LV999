import { useEffect, useRef, useState } from 'react';
import type { AccessiblePage } from '../../../../packages/contracts/src/index.js';
import { dateTime, problem, warning } from '../features/notion/labels.js';
import { browsePages, inspectPage } from '../ipc/backend.js';

export function PageBrowser({ workspaceId, onSelect, onStateChange, onBind, onOpen }: {
  onOpen?: (page: AccessiblePage) => void; onBind?: (page: AccessiblePage) => void;
  workspaceId: string; onSelect?: (page: AccessiblePage) => void; onStateChange?: () => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [reference, setReference] = useState('');
  const [pages, setPages] = useState<AccessiblePage[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string[]>([]);
  const inspection = useRef<HTMLDivElement>(null);
  const [inspected, setInspected] = useState<AccessiblePage | null>(null);
  const requestId = useRef(0),actionLock=useRef(false);
  const seenCursors = useRef(new Set<string>());

  async function load(reset: boolean, search = query) {
    if(actionLock.current)return;actionLock.current=true;
    const request = ++requestId.current;
    const nextQuery = reset ? search.trim() : appliedQuery;
    const nextCursor = reset ? undefined : cursor ?? undefined;
    setBusy(true); setFailure(null); setInspected(null);
    if (reset) { setPages([]); setCursor(null); setNotice([]); setAppliedQuery(nextQuery); seenCursors.current.clear(); }
    try {
      const response = await browsePages({ workspace_id: workspaceId, query: nextQuery, start_cursor: nextCursor });
      if (request !== requestId.current) return;
      if (!response.ok) { setFailure(problem(response)); setCursor(null); return; }
      const batch = response.data!;
      if (batch.next_cursor && seenCursors.current.has(batch.next_cursor)) {
        setFailure('分页未继续，已停止加载。请重新搜索。'); setCursor(null); return;
      }
      if (batch.next_cursor) seenCursors.current.add(batch.next_cursor);
      setPages(previous => [...new Map([...(reset ? [] : previous), ...batch.pages].map(page => [page.id, page])).values()]);
      setCursor(batch.next_cursor); setNotice(response.warnings);
    } catch { if (request === requestId.current) { setFailure('无法读取页面，请重新搜索。'); setCursor(null); } }
    finally { if (request === requestId.current) { actionLock.current=false;setBusy(false); void onStateChange?.().catch(()=>setFailure('列表已读取，但连接状态刷新失败。'));  } }
  }
  useEffect(() => { void load(true); return () => { requestId.current++;actionLock.current=false; }; }, [workspaceId]);

  useEffect(() => {
    if (inspected) {
      inspection.current?.focus({preventScroll:true});
      inspection.current?.scrollIntoView({block:'nearest'});
    }
  }, [inspected]);

  async function inspect(reference: string) {
    if(actionLock.current||!reference.trim())return;actionLock.current=true;
    const request = ++requestId.current;
    setBusy(true); setFailure(null); setInspected(null);
    try {
      const response = await inspectPage(workspaceId, reference.trim());
      if (request !== requestId.current) return;
      if (response.ok) setInspected(response.data!);
      else setFailure(problem(response));
    } catch { if (request === requestId.current) setFailure('无法验证页面，请检查连接。'); }
    finally { if (request === requestId.current) { actionLock.current=false;setBusy(false); void onStateChange?.().catch(()=>setFailure('列表已读取，但连接状态刷新失败。'));  } }
  }
  return <section className="page-browser" aria-label="共享页面">
    <div className="n-row"><h3>共享页面</h3>
      <span className="n-sub" role="status">已加载 {pages.length} 个页面{appliedQuery ? ' · '+appliedQuery : ''}</span></div>
    <p className="n-sub">只搜索已共享的标题。新页面可能还没有被索引，可以用完整链接或 ID 核对。</p>
    <div className="page-search" role="search">
      <label>页面标题<input value={query} maxLength={500} disabled={busy} placeholder="留空可查看全部共享页面"
        onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();void load(true);}}}/></label>
      <button type="button" disabled={busy} onClick={() => void load(true)}>搜索页面</button>
      <button type="button" disabled={busy} onClick={() => {setQuery(''); void load(true, '');}}>重置搜索</button>
    </div>
    <div className="page-search"><label>页面链接或 ID<input value={reference} maxLength={2048} disabled={busy}
      onChange={e=>{setReference(e.target.value);setInspected(null);}}
      onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();void inspect(reference);}}}/></label>
      <button type="button" disabled={busy || !reference.trim()} onClick={()=>void inspect(reference)}>核对链接</button></div>
    {busy && <p role="status">正在检查页面访问权限…</p>}
    {failure && <p role="alert" className="form-error">{failure}</p>}
    {notice.filter(n=>!n.startsWith('Search is an index')).map(n=><p key={n} className="field-hint">{warning(n)}</p>)}
    {inspected && <div className="page-inspection" role="region" aria-label="已核对页面" ref={inspection} tabIndex={-1}>
      <h3>{inspected.title}</h3><dl><dt>页面 ID</dt><dd className="mono">{inspected.id}</dd>
        <dt>上次编辑</dt><dd>{dateTime(inspected.last_edited_time)}</dd></dl>
      <details><summary>查看归属与链接</summary><dl><dt>工作区 ID</dt><dd className="mono">{inspected.workspace_id}</dd>
        <dt>页面链接</dt><dd className="mono">{inspected.url || '未提供'}</dd><dt>父级类型</dt><dd>{inspected.parent_kind}</dd></dl></details>
      {!inspected.root_eligible && <p className="n-sub" title={inspected.root_reason??''}>此页面不能设为项目根页面，请选择未归档的普通页面。</p>}
      <div className="workspace-actions">
        {onSelect && <button type="button" className="primary" disabled={!inspected.root_eligible || busy} onClick={()=>onSelect(inspected)}>设为项目根页面</button>}
        {onOpen && <button type="button" className="primary" disabled={busy} onClick={()=>onOpen(inspected)}>打开此页</button>}
        {onBind && <button type="button" disabled={busy || !inspected.root_eligible} onClick={()=>onBind(inspected)}>用此页绑定项目</button>}
      </div>
    </div>}
    {!busy && !pages.length && !failure && <p role="status">没有匹配的共享页面，请修改标题或核对完整链接。</p>}
    <ul className="page-results">{pages.map(item=><li key={item.id}>
      <div><strong>{item.title}</strong><span className="mono">{item.id}</span>
        <small>{item.parent_kind==='data_source_id'?'数据库记录':item.root_eligible?'普通页面':'不可用作项目根页面'}</small></div>
      <button type="button" disabled={busy} onClick={()=>void inspect(item.id)}>核对页面</button>
    </li>)}</ul>
    {cursor && <button type="button" disabled={busy} onClick={()=>void load(false)}>加载更多页面</button>}
  </section>;
}
