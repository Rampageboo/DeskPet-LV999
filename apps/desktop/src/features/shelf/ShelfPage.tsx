import { useEffect, useMemo, useState } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open } from '@tauri-apps/plugin-dialog';
import { readText, writeImage, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import * as api from './api.js';
import type { NearbyDevice, PullPlan, Retention, ShelfItem, ShelfState } from './api.js';
import { useShelf } from './useShelf.js';
import { formatBytes, formatPairCode, groupFingerprint, timeLeft, translateStatus } from './format.js';
import './shelf.css';

type Tab = 'mine' | 'nearby' | 'clipboard' | 'transfers';
const tabs: [Tab, string][] = [['mine', '我的文件架'], ['nearby', '附近设备'], ['clipboard', '剪贴板'], ['transfers', '传输记录']];
const retentions: [Retention, string][] = [['5m', '5 分钟'], ['15m', '15 分钟'], ['1d', '1 天']];
const native = '__TAURI_INTERNALS__' in window;

export function ShelfPage() {
  const [tab, setTab] = useState<Tab>('mine');
  const [toasts, setToasts] = useState<{ id: number; text: string; error: boolean }[]>([]);
  const toast = (text: string, error = false) => {
    const id = Date.now() + Math.random();
    setToasts(list => [...list.slice(-3), { id, text, error }]);
    window.setTimeout(() => setToasts(list => list.filter(t => t.id !== id)), error ? 8000 : 4500);
  };
  const { status, state } = useShelf(toast);
  const [retention, setRetention] = useState<Retention>(() => (localStorage.getItem('shelf.retention') as Retention) || '15m');
  useEffect(() => localStorage.setItem('shelf.retention', retention), [retention]);
  const run = async (action: () => Promise<unknown>) => { try { await action(); } catch (e) { toast(String(e), true); } };

  // Dropping files anywhere on the console window shares them.
  useEffect(() => {
    if (!native) return;
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'drop' && payload.paths.length) {
        const paths = payload.paths;
        setTab('mine');
        void run(() => api.publish(paths, retention));
      }
    });
    return () => { void off.then(stop => stop()); };
  }, [retention]);

  if (status.state !== 'ready' || !state) return <ShelfUnavailable status={status} />;
  const nearbyFiles = state.devices.filter(d => d.paired).reduce((n, d) => n + d.files.length, 0);
  return (
    <div className="shelf">
      <div className="shelf-bar">
        <div className="shelf-tabs" role="tablist">{tabs.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'selected' : ''} onClick={() => setTab(key)}>
            {label}{key === 'nearby' && nearbyFiles ? <span className="count">{nearbyFiles}</span> : null}
          </button>))}
        </div>
        <label className="retention">保留时间
          <select value={retention} onChange={e => setRetention(e.target.value as Retention)}>
            {retentions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {tab === 'mine' ? <MyShelf state={state} retention={retention} run={run} />
        : tab === 'nearby' ? <Nearby state={state} run={run} toast={toast} onPulled={() => setTab('transfers')} />
        : tab === 'clipboard' ? <Clipboard state={state} retention={retention} run={run} toast={toast} />
        : <Transfers state={state} run={run} />}
      <div className="shelf-toasts" aria-live="polite">{toasts.map(t => <div key={t.id} className={t.error ? 'error' : ''}>{t.text}</div>)}</div>
    </div>
  );
}

type Run = (action: () => Promise<unknown>) => Promise<void>;
type Toast = (text: string, error?: boolean) => void;

function ShelfUnavailable({ status }: { status: api.ShelfStatus }) {
  if (status.state === 'starting') return <p role="status">LocalShelf 正在启动…</p>;
  return (
    <div role="alert" className="backend-error">
      <h2>LocalShelf 不可用</h2>
      <p>{status.code === 'already_running' ? '独立版 LocalShelf 正在运行。请在它的托盘图标里退出，然后重启本程序；配对和文件会自动沿用。' : status.message ?? 'LocalShelf 已停止。'}</p>
    </div>
  );
}

function MyShelf({ state, retention, run }: { state: ShelfState; retention: Retention; run: Run }) {
  const pick = (directory: boolean) => run(async () => {
    const chosen = await open({ multiple: !directory, directory, title: directory ? '选择要上架的文件夹' : '选择要上架的文件' });
    const paths = chosen === null ? [] : Array.isArray(chosen) ? chosen : [chosen];
    if (paths.length) await api.publish(paths, retention);
  });
  return (
    <section>
      <div className="drop-hint">
        <div><strong>把文件拖到这里，或拖到桌宠身上</strong><p>同一局域网里已配对的电脑会看到它们，需要时主动拉取。原文件不会被修改或删除。</p></div>
        <div className="actions"><button className="primary" onClick={() => void pick(false)}>添加文件</button><button onClick={() => void pick(true)}>添加文件夹</button></div>
      </div>
      {state.shelf.length === 0 ? <p className="empty">文件架是空的。</p> : (
        <ul className="shelf-list">{state.shelf.map(item => (
          <li key={item.id}>
            <ItemName item={item} />
            <span className="muted">{formatBytes(item.size)} · {timeLeft(item.expiresAt)}</span>
            <button onClick={() => void run(() => api.unshare(item.id))}>取消共享</button>
          </li>))}
        </ul>)}
    </section>
  );
}

function ItemName({ item }: { item: ShelfItem }) {
  return <span className="item-name" title={item.name}>{item.kind === 'folder' ? '📁' : '📄'} {item.name}</span>;
}

function Nearby({ state, run, toast, onPulled }: { state: ShelfState; run: Run; toast: Toast; onPulled: () => void }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pairing, setPairing] = useState<NearbyDevice | null>(null);
  const [conflict, setConflict] = useState<{ device: NearbyDevice; file: ShelfItem; plan: PullPlan } | null>(null);
  const devices = useMemo(() => [...state.devices].sort((a, b) => Number(b.paired) - Number(a.paired) || Number(b.online) - Number(a.online)), [state.devices]);
  const selected = devices.find(d => d.id === selectedId) ?? devices.find(d => d.paired) ?? devices[0];

  const startPull = (device: NearbyDevice, file: ShelfItem, chooseFolder: boolean) => run(async () => {
    let directory: string | undefined;
    if (chooseFolder) {
      const chosen = await open({ directory: true, title: `把 ${file.name} 保存到…` });
      if (typeof chosen !== 'string') return;
      directory = chosen;
    }
    const plan = await api.planPull(device.id, file.id, directory);
    if (plan.conflict === 'identical') { toast(`${file.name} 已存在，内容完全相同，无需下载。`); return; }
    if (plan.conflict === 'different') { setConflict({ device, file, plan }); return; }
    await api.pull(device.id, file.id, plan.destination, 'new');
    onPulled();
  });
  const resolve = (mode: api.PullMode) => conflict && void run(async () => {
    const { device, file, plan } = conflict;
    setConflict(null);
    await api.pull(device.id, file.id, plan.destination, mode, plan.existingSha256);
    onPulled();
  });

  return (
    <section className="nearby">
      <aside>
        <div className="nearby-head"><strong>局域网里的电脑</strong><button onClick={() => void run(api.refreshShelf)} title="刷新">↻</button></div>
        {devices.length === 0 ? <p className="muted">还没有发现其他电脑。确认它们也在运行，并处于同一网络。</p> : (
          <ul>{devices.map(device => (
            <li key={device.id}><button className={device.id === selected?.id ? 'selected' : ''} onClick={() => setSelectedId(device.id)}>
              <i className={device.online ? 'online' : ''} />{device.name}<small>{translateStatus(device.status)}</small>
            </button></li>))}
          </ul>)}
        <MyPairCode state={state} />
      </aside>
      <div className="nearby-files">
        {!selected ? null : !selected.paired ? (
          <div className="empty"><p>{selected.name} 还没有配对。</p><button className="primary" disabled={!selected.online} onClick={() => setPairing(selected)}>配对</button></div>
        ) : selected.files.length === 0 ? <p className="empty">{selected.name} 的文件架是空的。</p> : (
          <ul className="shelf-list">{selected.files.map(file => (
            <li key={file.id}>
              <ItemName item={file} />
              <span className="muted">{formatBytes(file.size)} · {timeLeft(file.expiresAt)}</span>
              <span className="actions">
                <button className="primary" onClick={() => void startPull(selected, file, false)}>拉取到下载</button>
                <button onClick={() => void startPull(selected, file, true)}>另存到…</button>
              </span>
            </li>))}
          </ul>)}
      </div>
      {pairing ? <PairDialog state={state} device={pairing} onClose={() => setPairing(null)} run={run} toast={toast} /> : null}
      {conflict ? (
        <div className="shelf-modal" role="dialog" aria-label="文件已存在">
          <div><h3>已有一个不同的同名文件</h3><p className="mono">{conflict.plan.destination}</p>
            <div className="actions">
              <button className="primary" onClick={() => resolve('overwrite')}>覆盖（旧文件保留 7 天）</button>
              <button onClick={() => resolve('keep_both')}>两个都保留</button>
              <button onClick={() => setConflict(null)}>取消</button>
            </div></div>
        </div>) : null}
    </section>
  );
}

function MyPairCode({ state }: { state: ShelfState }) {
  return (
    <div className="my-code">
      <small>本机配对码（5 分钟有效）</small>
      <strong>{formatPairCode(state.device.pairCode)}</strong>
      <small>本机安全 ID：{groupFingerprint(state.device.fingerprint)}</small>
    </div>
  );
}

function PairDialog({ state, device, onClose, run, toast }: { state: ShelfState; device: NearbyDevice; onClose: () => void; run: Run; toast: Toast }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = () => { setBusy(true); void run(async () => { const result = await api.pair(device.id, code); toast(`已与 ${result.name} 配对。`); onClose(); }).finally(() => setBusy(false)); };
  return (
    <div className="shelf-modal" role="dialog" aria-label={`与 ${device.name} 配对`}>
      <form onSubmit={e => { e.preventDefault(); submit(); }}>
        <h3>与 {device.name} 配对</h3>
        <p>先核对两边显示的安全 ID 一致，再输入<strong>对方电脑</strong>上显示的六位配对码。</p>
        <dl><dt>对方安全 ID</dt><dd className="mono">{groupFingerprint(device.fingerprint)}</dd><dt>本机安全 ID</dt><dd className="mono">{groupFingerprint(state.device.fingerprint)}</dd></dl>
        <input autoFocus inputMode="numeric" maxLength={7} placeholder="000 000" value={code} onChange={e => setCode(e.target.value.replace(/[^\d ]/g, ''))} />
        <div className="actions"><button className="primary" disabled={busy || code.replace(/\D/g, '').length !== 6}>{busy ? '配对中…' : '配对'}</button><button type="button" onClick={onClose}>取消</button></div>
      </form>
    </div>
  );
}

function Clipboard({ state, retention, run, toast }: { state: ShelfState; retention: Retention; run: Run; toast: Toast }) {
  const [text, setText] = useState('');
  const share = (value: string) => run(async () => { if (!value.trim()) { toast('没有可共享的文字。', true); return; } await api.shareText(value, retention); setText(''); toast('文字已放到剪贴板架上。'); });
  const copy = (device: NearbyDevice, itemId: string) => run(async () => {
    const result = await api.remoteClipboard(device.id, itemId);
    if (result.kind === 'text') await writeText(result.text); else await writeImage(result.path);
    toast('已复制到本机剪贴板。');
  });
  const remote = state.devices.filter(d => d.paired && d.clipboard.length);
  return (
    <section className="clipboard">
      <div className="clip-compose">
        <textarea value={text} onChange={e => setText(e.target.value)} placeholder="输入或粘贴要发给其他电脑的文字" rows={3} />
        <div className="actions"><button className="primary" onClick={() => void share(text)}>共享这段文字</button><button onClick={() => void run(async () => share(await readText()))}>共享当前剪贴板</button></div>
      </div>
      <h3>本机已共享</h3>
      {state.clipboard.length === 0 ? <p className="muted">暂无。</p> : <ul className="shelf-list">{state.clipboard.map(item => <li key={item.id}><span className="item-name">{item.kind === 'text' ? '📝' : '🖼'} {item.preview}</span><span className="muted">{timeLeft(item.expiresAt)}</span></li>)}</ul>}
      <h3>其他电脑共享的</h3>
      {remote.length === 0 ? <p className="muted">暂无。</p> : remote.map(device => (
        <div key={device.id}><small className="muted">{device.name}</small>
          <ul className="shelf-list">{device.clipboard.map(item => <li key={item.id}><span className="item-name">{item.kind === 'text' ? '📝' : '🖼'} {item.preview}</span><span className="muted">{timeLeft(item.expiresAt)}</span><button onClick={() => void copy(device, item.id)}>复制</button></li>)}</ul>
        </div>))}
    </section>
  );
}

function Transfers({ state, run }: { state: ShelfState; run: Run }) {
  return (
    <section>
      {state.transfers.length === 0 ? <p className="muted">本次运行还没有传输。</p> : (
        <ul className="shelf-list">{state.transfers.map(t => (
          <li key={t.id} className="transfer">
            <span className="item-name">{t.name}<small className="muted"> 来自 {t.device}</small></span>
            <span className="muted">{translateStatus(t.status)}{t.status.startsWith('Downloading') ? ` · ${Math.round(t.progress * 100)}% · ${formatBytes(t.speed)}/s` : ` · ${formatBytes(t.total)}`}</span>
            <progress max={1} value={t.progress} />
          </li>))}
        </ul>)}
      <h3>覆盖保护（7 天）</h3>
      {state.history.length === 0 ? <p className="muted">没有被覆盖的旧版本。</p> : (
        <ul className="shelf-list">{state.history.map(b => (
          <li key={b.id}>
            <span className="item-name" title={b.originalPath}>{b.name}</span>
            <span className="muted">{formatBytes(b.size)} · {timeLeft(b.expiresAt)}</span>
            <span className="actions">
              <button onClick={() => void run(() => revealItemInDir(b.originalPath))}>打开位置</button>
              <button onClick={() => { if (confirm(`用旧版本替换 ${b.originalPath}？当前文件会先被保护。`)) void run(() => api.restoreBackup(b.id)); }}>恢复</button>
              <button onClick={() => { if (confirm(`永久删除 ${b.name} 的这个旧版本？`)) void run(() => api.deleteBackup(b.id)); }}>删除</button>
            </span>
          </li>))}
        </ul>)}
    </section>
  );
}
