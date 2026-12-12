import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { readText, writeImage, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import * as api from './api.js';
import type { NearbyDevice, PullPlan, Retention, ShelfItem, ShelfState } from './api.js';
import { useShelf } from './useShelf.js';
import { filterShelfItems, formatBytes, formatPairCode, groupFingerprint, isDownloading, shelfError, timeLeft, transferProgress, translateStatus, validRetention } from './format.js';
import './shelf.css';

type Tab = 'mine' | 'nearby' | 'clipboard' | 'transfers';
const tabs: [Tab, string][] = [['mine', '我的文件架'], ['nearby', '附近设备'], ['clipboard', '剪贴板'], ['transfers', '传输记录']];
const retentions: [Retention, string][] = [['5m', '5 分钟'], ['15m', '15 分钟'], ['1d', '1 天']];
const native = '__TAURI_INTERNALS__' in window;
type Run = (action: () => Promise<unknown>) => Promise<void>;
type Toast = (text: string, error?: boolean) => void;

export function ShelfPage() {
  const [tab, setTab] = useState<Tab>('mine');
  const [toasts, setToasts] = useState<{ id: number; text: string; error: boolean }[]>([]);
  const timers = useRef(new Set<number>());
  useEffect(() => () => { timers.current.forEach(timer => window.clearTimeout(timer)); }, []);
  const toast: Toast = useCallback((text, error = false) => {
    const id = Date.now() + Math.random();
    setToasts(list => [...list.slice(-2), { id, text, error }]);
    const timer = window.setTimeout(() => { timers.current.delete(timer); setToasts(list => list.filter(t => t.id !== id)); }, error ? 8000 : 4500);
    timers.current.add(timer);
  }, []);
  const { status, state } = useShelf(toast, true);
  const [retention, setRetention] = useState<Retention>(() => { try { return validRetention(localStorage.getItem('shelf.retention')); } catch { return '15m'; } });
  useEffect(() => {
    try { localStorage.setItem('shelf.retention', retention); } catch { /* The host also remembers this choice. */ }
    if (native) void invoke('pet_control', { action: 'retention', value: retention })
      .catch(() => toast('桌宠未能同步这次共享时长。', true));
  }, [retention, toast]);
  const run: Run = useCallback(async action => { try { await action(); } catch (error) { toast(shelfError(error), true); } }, [toast]);
  const [, tick] = useState(0);
  useEffect(() => { const timer = window.setInterval(() => tick(value => value + 1), 30000); return () => window.clearInterval(timer); }, []);
  const ready = status.state === 'ready' && !!state;
  useEffect(() => {
    if (!native || !ready) return;
    let alive = true;
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (alive && payload.type === 'drop' && payload.paths.length) {
        setTab('mine');
        void run(async () => { await api.publish(payload.paths, retention); toast('正在准备共享，完成后会出现在文件架中。'); });
      }
    });
    void off.catch(() => { if (alive) toast('暂时无法接收拖放，请使用“添加文件”。', true); });
    return () => { alive = false; void off.then(stop => stop()).catch(() => {}); };
  }, [retention, ready, run, toast]);

  const nearbyFiles = state?.devices.filter(device => device.paired && device.online).reduce((count, device) => count + device.files.length, 0) ?? 0;
  const active = state?.transfers.filter(transfer => isDownloading(transfer.status)).length ?? 0;
  return <div className="shelf">
    <header className="shelf-overview">
      <div><span className="shelf-eyebrow">LOCAL SHELF</span><h2>文件在身边，设备之间随手传</h2><p className="muted">同一局域网内配对共享，接收端主动拉取。共享原件保持完整。</p></div>
      <div className="shelf-metrics" aria-label="文件架概况"><span><strong>{state?.shelf.length ?? '—'}</strong>本机共享</span><span><strong>{state?.devices.filter(device => device.online && device.paired).length ?? '—'}</strong>在线已配对</span><span><strong>{active}</strong>正在传输</span></div>
    </header>
    {ready ? <>
      <div className="shelf-bar">
        <div className="shelf-tabs" role="tablist" aria-label="文件架功能">{tabs.map(([key, label], index) => <button key={key} id={`shelf-tab-${key}`} role="tab" aria-controls={`shelf-panel-${key}`} tabIndex={tab === key ? 0 : -1} aria-selected={tab === key} className={tab === key ? 'selected' : ''} onClick={() => setTab(key)} onKeyDown={event => {
          let next: number;
          if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
          else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
          else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = tabs.length - 1;
          else return;
          event.preventDefault(); setTab(tabs[next][0]); document.getElementById(`shelf-tab-${tabs[next][0]}`)?.focus();
        }}>{label}{key === 'nearby' && nearbyFiles > 0 ? <span className="count">{nearbyFiles}</span> : key === 'transfers' && active > 0 ? <span className="count">{active}</span> : null}</button>)}</div>
        <label className="retention" title="适用于接下来添加的文件和剪贴板内容">新共享保留<select value={retention} onChange={event => setRetention(validRetention(event.target.value))}>{retentions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      </div>
      <div role="tabpanel" id={`shelf-panel-${tab}`} aria-labelledby={`shelf-tab-${tab}`} tabIndex={0}>
        {tab === 'mine' ? <MyShelf state={state} retention={retention} run={run} toast={toast} /> : tab === 'nearby' ? <Nearby state={state} run={run} toast={toast} onPulled={() => setTab('transfers')} /> : tab === 'clipboard' ? <Clipboard state={state} retention={retention} run={run} toast={toast} /> : <Transfers state={state} run={run} onBrowse={() => setTab('nearby')} />}
      </div>
    </> : <ShelfUnavailable status={status} />}
    <div className="shelf-toasts" aria-live="polite" aria-relevant="additions">{toasts.map(item => <div key={item.id} className={item.error ? 'error' : ''}><span>{item.text}</span><button aria-label="关闭提示" onClick={() => setToasts(list => list.filter(toast => toast.id !== item.id))}>×</button></div>)}</div>
  </div>;
}

function usePending(run: Run) {
  const lock = useRef(new Set<string>());
  const [pending, setPending] = useState(new Set<string>());
  const act = async (key: string, action: () => Promise<unknown>) => {
    if (lock.current.has(key)) return;
    lock.current.add(key); setPending(new Set(lock.current));
    try { await run(action); } finally { lock.current.delete(key); setPending(new Set(lock.current)); }
  };
  return { busy: (key: string) => pending.has(key), act };
}

function ShelfUnavailable({ status }: { status: api.ShelfStatus }) {
  if (status.state === 'starting' || status.state === 'ready') return <div className="shelf-loading" role="status"><span className="shelf-spinner" />{status.state === 'starting' ? '正在启动 LocalShelf…' : '正在读取文件架…'}<p className="muted">准备就绪后会自动显示。</p></div>;
  return <div role="alert" className="shelf-unavailable"><h3>暂时无法使用文件架</h3><p>{status.code === 'already_running' ? '独立版 LocalShelf 正在运行。请在它的托盘图标里退出，然后重启本程序；配对和文件会自动沿用。' : status.message ?? 'LocalShelf 已停止，请重新启动桌面应用。'}</p><p className="muted">连接恢复后会自动更新。若组件已退出，请重新启动桌面应用。</p></div>;
}

function FileTools({ items, children }: { items: ShelfItem[]; children: (items: ShelfItem[]) => ReactNode }) {
  const [query, setQuery] = useState(''); const [kind, setKind] = useState('all'); const [sort, setSort] = useState('newest');
  const files = useMemo(() => filterShelfItems(items, query, kind, sort), [items, query, kind, sort]);
  return <><div className="shelf-tools"><label className="shelf-search"><span aria-hidden="true">⌕</span><input aria-label="搜索文件名" type="search" value={query} placeholder="搜索文件名…" onChange={event => setQuery(event.target.value)} /></label><select aria-label="文件类型" value={kind} onChange={event => setKind(event.target.value)}><option value="all">全部类型</option><option value="file">文件</option><option value="folder">文件夹</option></select><select aria-label="文件排序" value={sort} onChange={event => setSort(event.target.value)}><option value="newest">最近共享</option><option value="name">名称 A–Z</option><option value="size">大小从大到小</option></select><span className="muted">{files.length} / {items.length} 项</span></div>{files.length === 0 ? <Empty title="没有匹配的文件" text="试试其他名称或文件类型。" /> : children(files)}</>;
}

function Empty({ title, text }: { title: string; text?: string }) {
  return <div className="shelf-empty"><span aria-hidden="true">▤</span><strong>{title}</strong>{text ? <p>{text}</p> : null}</div>;
}

function MyShelf({ state, retention, run, toast }: { state: ShelfState; retention: Retention; run: Run; toast: Toast }) {
  const { busy, act } = usePending(run);
  const pick = (directory: boolean) => act('publish', async () => {
    const chosen = await open({ multiple: !directory, directory, title: directory ? '选择要上架的文件夹' : '选择要上架的文件' });
    const paths = chosen === null ? [] : Array.isArray(chosen) ? chosen : [chosen];
    if (paths.length) { await api.publish(paths, retention); toast('正在准备共享，完成后会出现在文件架中。'); }
  });
  return <section><div className="drop-hint"><div><strong>拖入文件，马上放到文件架</strong><p>也可以拖到桌宠身上。配对电脑可在到期前拉取，取消共享不会删除原件。</p></div><div className="actions"><button className="primary" disabled={busy('publish')} onClick={() => void pick(false)}>{busy('publish') ? '正在添加…' : '添加文件'}</button><button disabled={busy('publish')} onClick={() => void pick(true)}>添加文件夹</button></div></div>{state.shelf.length === 0 ? <Empty title="文件架还是空的" text="添加文件或文件夹，开始在设备间共享。" /> : <FileTools items={state.shelf}>{files => <ul className="shelf-list">{files.map(item => <li key={item.id}><ItemName item={item} /><span className="muted">{formatBytes(item.size)} · {timeLeft(item.expiresAt)}</span><button disabled={busy(item.id)} onClick={() => void act(item.id, () => api.unshare(item.id))}>{busy(item.id) ? '正在取消…' : '取消共享'}</button></li>)}</ul>}</FileTools>}</section>;
}

function ItemName({ item }: { item: ShelfItem }) {
  return <span className="item-name" title={item.name}><span className={`shelf-file-icon ${item.kind}`} aria-hidden="true">{item.kind === 'folder' ? '▰' : '▤'}</span>{item.name}</span>;
}

function Nearby({ state, run, toast, onPulled }: { state: ShelfState; run: Run; toast: Toast; onPulled: () => void }) {
  const [selectedId, setSelectedId] = useState<string | null>(null); const [pairingId, setPairingId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ device: NearbyDevice; file: ShelfItem; plan: PullPlan } | null>(null);
  const { busy, act } = usePending(run);
  const devices = useMemo(() => [...state.devices].sort((a, b) => Number(b.online) - Number(a.online) || Number(b.paired) - Number(a.paired) || a.name.localeCompare(b.name, 'zh-CN')), [state.devices]);
  const selected = devices.find(device => device.id === selectedId) ?? devices.find(device => device.paired && device.online) ?? devices[0];
  const pairing = devices.find(device => device.id === pairingId && !device.paired);
  const startPull = (device: NearbyDevice, file: ShelfItem, chooseFolder: boolean) => act(file.id, async () => {
    let directory: string | undefined;
    if (chooseFolder) { const chosen = await open({ directory: true, title: `把 ${file.name} 保存到…` }); if (typeof chosen !== 'string') return; directory = chosen; }
    const plan = await api.planPull(device.id, file.id, directory);
    if (plan.conflict === 'identical') { toast(`${file.name} 已存在，内容完全相同，无需下载。`); return; }
    if (plan.conflict === 'different') { setConflict({ device, file, plan }); return; }
    await api.pull(device.id, file.id, plan.destination, 'new'); onPulled();
  });
  const resolve = (mode: api.PullMode) => conflict && void act('resolve', async () => { await api.pull(conflict.device.id, conflict.file.id, conflict.plan.destination, mode, conflict.plan.existingSha256); setConflict(null); onPulled(); });
  return <section className="nearby"><aside><div className="nearby-head"><strong>局域网里的电脑</strong><button aria-label="刷新附近设备" disabled={busy('refresh')} onClick={() => void act('refresh', api.refreshShelf)}>{busy('refresh') ? '刷新中…' : '刷新'}</button></div>
    {devices.length === 0 ? <p className="muted">尚未发现其他电脑。请确认对方已启动 LocalShelf，并连接同一局域网。</p> : <ul>{devices.map(device => <li key={device.id}><button aria-pressed={device.id === selected?.id} className={device.id === selected?.id ? 'selected' : ''} onClick={() => setSelectedId(device.id)}><i className={device.online ? 'online' : ''} /><span className="device-name" title={device.name}>{device.name}</span><small>{!device.online ? '离线' : translateStatus(device.status)} · {device.paired ? '已配对' : '未配对'}</small></button></li>)}</ul>}<MyPairCode state={state} /></aside>
    <div className="nearby-files">{!selected ? <Empty title="等待发现设备" text="在另一台电脑打开文件架后，设备会显示在这里。" /> : <><div className="shelf-section-head"><div><h3>{selected.name}</h3><p className="muted">{selected.online ? selected.paired ? `${selected.files.length} 项共享 · 传输内容经过校验` : '配对后即可查看共享文件和剪贴板' : '设备离线，下面是上次看到的共享内容'}</p></div><span className={`shelf-status ${selected.online ? 'ready' : ''}`}>{selected.online ? '在线' : '离线'}</span></div>{!selected.paired ? <div className="shelf-empty"><strong>连接你信任的电脑</strong><p>核对安全 ID，再输入对方的配对码。</p><button className="primary" disabled={!selected.online} onClick={() => setPairingId(selected.id)}>配对</button></div> : selected.files.length === 0 ? <Empty title="对方的文件架是空的" text="对方添加文件后，在这里刷新即可查看。" /> : <FileTools key={selected.id} items={selected.files}>{files => <ul className="shelf-list">{files.map(file => <li key={file.id}><ItemName item={file} /><span className="muted">{formatBytes(file.size)} · {timeLeft(file.expiresAt)}</span><span className="actions"><button className="primary" disabled={!selected.online || busy(file.id) || Date.parse(file.expiresAt) <= Date.now()} onClick={() => void startPull(selected, file, false)}>{busy(file.id) ? '准备中…' : '拉取到下载'}</button><button disabled={!selected.online || busy(file.id) || Date.parse(file.expiresAt) <= Date.now()} onClick={() => void startPull(selected, file, true)}>另存到…</button></span></li>)}</ul>}</FileTools>}</>}</div>
    {pairing ? <PairDialog key={pairing.id} state={state} device={pairing} onClose={() => setPairingId(null)} run={run} toast={toast} /> : null}
    {conflict ? <Modal title="已有一个不同的同名文件" onClose={busy('resolve') ? undefined : () => setConflict(null)}><p>可以保留两个文件，或覆盖并保护旧版本 7 天。</p><p className="mono shelf-path">{conflict.plan.destination}</p><div className="actions"><button className="primary" disabled={busy('resolve')} onClick={() => resolve('keep_both')}>{busy('resolve') ? '正在提交…' : '两个都保留'}</button><button disabled={busy('resolve')} onClick={() => resolve('overwrite')}>覆盖并保护旧版本</button><button disabled={busy('resolve')} onClick={() => setConflict(null)}>取消</button></div></Modal> : null}
  </section>;
}

function MyPairCode({ state }: { state: ShelfState }) {
  return <div className="my-code"><small>{state.device.name} 的配对码</small><strong>{formatPairCode(state.device.pairCode)}</strong><small>{timeLeft(state.device.pairCodeExpiresAt)} · 到期自动更新</small><small>本机安全 ID</small><span className="mono">{groupFingerprint(state.device.fingerprint)}</span></div>;
}

function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose?: () => void }) {
  const content = useRef<HTMLDivElement>(null); const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    const focusable = () => Array.from(content.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select, textarea, [tabindex="0"]') ?? []);
    (content.current?.querySelector<HTMLElement>('[autofocus]') ?? focusable()[0] ?? content.current)?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close.current?.(); }
      if (event.key !== 'Tab') return;
      const nodes = focusable(); const first = nodes[0]; const last = nodes.at(-1);
      if (!first) { event.preventDefault(); content.current?.focus(); }
      else if (event.shiftKey && (document.activeElement === first || !content.current?.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !content.current?.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keydown);
    return () => { document.removeEventListener('keydown', keydown); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  return <div className="shelf-modal" onClick={event => { if (event.target === event.currentTarget) onClose?.(); }}><div ref={content} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}><h3>{title}</h3>{children}</div></div>;
}

function PairDialog({ state, device, onClose, run, toast }: { state: ShelfState; device: NearbyDevice; onClose: () => void; run: Run; toast: Toast }) {
  const [code, setCode] = useState(''); const { busy, act } = usePending(run);
  const submit = () => void act('pair', async () => { const result = await api.pair(device.id, code); toast(`已与 ${result.name} 配对。`); onClose(); });
  return <Modal title={`与 ${device.name} 配对`} onClose={busy('pair') ? undefined : onClose}><form onSubmit={event => { event.preventDefault(); if (device.online && code.length === 6) submit(); }}><p>请核对本机安全 ID 与对方显示的“对方安全 ID”一致，再输入<strong>对方电脑</strong>的六位配对码。</p><dl><dt>对方安全 ID</dt><dd className="mono">{groupFingerprint(device.fingerprint)}</dd><dt>本机安全 ID</dt><dd className="mono">{groupFingerprint(state.device.fingerprint)}</dd></dl><label className="muted" htmlFor="shelf-pair-code">对方电脑的配对码</label><input id="shelf-pair-code" autoFocus aria-describedby={!device.online ? 'shelf-pair-offline' : undefined} autoComplete="off" inputMode="numeric" maxLength={7} placeholder="000 000" value={formatPairCode(code)} disabled={busy('pair')} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />{!device.online ? <p className="shelf-error-text" id="shelf-pair-offline">对方已离线，请等待设备重新连接。</p> : null}<div className="actions"><button className="primary" disabled={busy('pair') || !device.online || code.length !== 6}>{busy('pair') ? '配对中…' : '配对'}</button><button type="button" disabled={busy('pair')} onClick={onClose}>取消</button></div></form></Modal>;
}

function Clipboard({ state, retention, run, toast }: { state: ShelfState; retention: Retention; run: Run; toast: Toast }) {
  const [text, setText] = useState(''); const { busy, act } = usePending(run);
  const share = async (value: string) => { if (!value.trim()) { toast('没有可共享的文字。', true); return; } await api.shareText(value, retention); setText(current => current === value ? '' : current); toast('文字已放到剪贴板架上。'); };
  const copy = (device: NearbyDevice, itemId: string) => act(itemId, async () => { const result = await api.remoteClipboard(device.id, itemId); if (result.kind === 'text') await writeText(result.text); else await writeImage(result.path); toast('已复制到本机剪贴板。'); });
  const remote = state.devices.filter(device => device.paired && device.clipboard.length);
  return <section className="clipboard"><div className="clip-compose"><label htmlFor="shelf-clipboard-text">共享一段文字</label><p className="muted">仅在你主动共享后，已配对的电脑才会看到内容。</p><textarea id="shelf-clipboard-text" value={text} onChange={event => setText(event.target.value)} placeholder="输入或粘贴要发给其他电脑的文字" rows={4} /><div className="actions"><button className="primary" disabled={busy('share') || !text.trim()} onClick={() => void act('share', () => share(text))}>{busy('share') ? '共享中…' : '共享这段文字'}</button><button disabled={busy('share')} onClick={() => void act('share', async () => share(await readText()))}>共享当前剪贴板</button><span className="muted">{text.length.toLocaleString()} 字符</span></div></div><h3>本机已共享 <small className="muted">{state.clipboard.length} 项</small></h3>{state.clipboard.length === 0 ? <Empty title="尚未共享剪贴板内容" /> : <ul className="shelf-list">{state.clipboard.map(item => <li key={item.id}><span className="item-name" title={item.preview}>{item.kind === 'text' ? '📝' : '🖼'} {item.preview}</span><span className="muted">{timeLeft(item.expiresAt)}</span></li>)}</ul>}<h3>其他电脑共享的</h3>{remote.length === 0 ? <Empty title="暂无来自其他电脑的内容" text="先在附近设备中配对，再由对方主动共享。" /> : remote.map(device => <div key={device.id}><p className="muted">{device.name}{!device.online ? ' · 离线' : ''}</p><ul className="shelf-list">{device.clipboard.map(item => <li key={item.id}><span className="item-name" title={item.preview}>{item.kind === 'text' ? '📝' : '🖼'} {item.preview}</span><span className="muted">{timeLeft(item.expiresAt)}</span><button disabled={!device.online || busy(item.id) || Date.parse(item.expiresAt) <= Date.now()} onClick={() => void copy(device, item.id)}>{busy(item.id) ? '复制中…' : '复制到本机'}</button></li>)}</ul></div>)}</section>;
}

function Transfers({ state, run, onBrowse }: { state: ShelfState; run: Run; onBrowse: () => void }) {
  const [filter, setFilter] = useState('all'); const { busy, act } = usePending(run);
  const transfers = state.transfers.filter(transfer => filter === 'all' || (filter === 'active' ? isDownloading(transfer.status) : filter === 'failed' ? transfer.status === 'Failed' : !isDownloading(transfer.status) && transfer.status !== 'Failed'));
  return <section><div className="shelf-section-head"><div><h3>传输记录</h3><p className="muted">文件校验通过后才会保存。失败时可回到附近设备重新拉取。</p></div><select aria-label="筛选传输状态" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">全部传输</option><option value="active">正在传输</option><option value="complete">已完成</option><option value="failed">失败</option></select></div>{transfers.length === 0 ? <Empty title={state.transfers.length === 0 ? '本次运行还没有传输' : '没有此状态的传输'} text="在附近设备选择文件，拉取后可在这里查看进度。" /> : <ul className="shelf-list">{transfers.map(transfer => <li key={transfer.id} className={`transfer ${transfer.status === 'Failed' ? 'failed' : ''}`}><span className="item-name" title={transfer.name}>{transfer.name}<small className="muted">来自 {transfer.device}</small></span><span className={`shelf-status ${transfer.status === 'Failed' ? 'failed' : isDownloading(transfer.status) ? 'active' : 'ready'}`}>{translateStatus(transfer.status)}</span><div className="transfer-detail"><span>{formatBytes(transfer.done)} / {formatBytes(transfer.total)}</span><span>{isDownloading(transfer.status) ? `${Math.round(transferProgress(transfer.progress) * 100)}% · ${formatBytes(transfer.speed)}/s` : transfer.status === 'Failed' ? '请重新拉取，已下载的内容会尝试续传' : '内容已校验'}</span></div>{transfer.status === 'Failed' ? <div className="actions"><button onClick={onBrowse}>返回附近设备重试</button></div> : null}{isDownloading(transfer.status) ? <progress aria-label={`${transfer.name} 下载进度`} max={1} value={transferProgress(transfer.progress)} /> : null}</li>)}</ul>}<div className="shelf-section-head history-head"><div><h3>覆盖保护</h3><p className="muted">旧版本保留 7 天。恢复前会先保护当前文件，删除只移除这份备份。</p></div><span className="muted">{state.history.length} 个旧版本</span></div>{state.history.length === 0 ? <Empty title="没有被覆盖的旧版本" /> : <ul className="shelf-list">{state.history.map(backup => <li key={backup.id}><span className="item-name" title={backup.originalPath}>{backup.name}<small className="muted">{backup.originalPath}</small></span><span className="muted">{formatBytes(backup.size)} · {timeLeft(backup.expiresAt)}</span><span className="actions"><button disabled={busy(backup.id)} onClick={() => void act(backup.id, () => revealItemInDir(backup.originalPath))}>打开位置</button><button disabled={busy(backup.id)} onClick={() => { if (confirm(`用旧版本替换 ${backup.originalPath}？当前文件会先被保护。`)) void act(backup.id, () => api.restoreBackup(backup.id)); }}>恢复</button><button className="shelf-danger" disabled={busy(backup.id)} onClick={() => { if (confirm(`永久删除 ${backup.name} 的这个旧版本？`)) void act(backup.id, () => api.deleteBackup(backup.id)); }}>删除</button></span></li>)}</ul>}</section>;
}
