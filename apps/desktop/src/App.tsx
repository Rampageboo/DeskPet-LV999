import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import type { Snapshot } from '../../../packages/contracts/src/index.js';
import { getSnapshot } from './ipc/backend.js';
import { NavIcon } from './components/NavIcon.js';
import { TitleBar } from './components/TitleBar.js';
import { useDesktopFeatures, UpdateNotice } from './components/DesktopSettings.js';
import { findPage, groups, pages, type ConsoleContext, type ConsolePage, type Destination, type Navigate } from './console/pages.js';

import './features/notion/notion.css';

const native = '__TAURI_INTERNALS__' in window;

// In WebView2 the browser chrome may take focus after the last control.
// Cycle within open Notion dialogs, excluding collapsed or disabled inputs.
function cycleDialogFocus(event: React.KeyboardEvent) {
  if (event.key !== 'Tab' || event.defaultPrevented || !(event.target instanceof Element)) return;
  const dialog = event.target.closest<HTMLDialogElement>('dialog.connection-dialog[open]');
  if (!dialog) return;
  const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
    'input:enabled, select:enabled, textarea:enabled, button:enabled, summary, a[href], [tabindex="0"]',
  )).filter(control=>control.tabIndex>=0 && control.getClientRects().length && !control.matches(':disabled'));
  const first = controls[0], last = controls.at(-1);
  if (!first || !last) {event.preventDefault();return;}
  if (event.shiftKey && event.target === first) {event.preventDefault();last.focus();}
  else if (!event.shiftKey && event.target === last) {event.preventDefault();first.focus();}
}

/** Console shell: navigation, header and the Notion snapshot shared by the Notion pages. */
export function App() {
  const desktop = useDesktopFeatures();
  const [pageId, setPageId] = useState(native ? '' : 'Home');
  const current = useRef(pageId);
  current.current = pageId;
  const [destination, setDestination] = useState<Destination>();
  const [leaving, setLeaving] = useState<{ id: string; target?: Destination }>();
  const leaveDialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLElement>(null);
  useEffect(() => { content.current?.scrollTo(0, 0); }, [pageId]);
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef<Promise<void> | null>(null);
  const refreshAgain = useRef(false);
  const refresh = useCallback(() => {
    // A write can finish after an earlier focus refresh started. Coalesce
    // requests, but always read once more after that write.
    if (inFlight.current) { refreshAgain.current = true; return inFlight.current; }
    setLoading(true);
    const request = (async () => {
      do {
        refreshAgain.current = false;
        try {
          const snapshot = await getSnapshot();
          if (!refreshAgain.current) { setData(snapshot); setError(null); }
        } catch (error) {
          setError(error instanceof Error ? error.message : String(error));
        }
      } while (refreshAgain.current);
    })().finally(() => { setLoading(false); inFlight.current = null; });
    inFlight.current = request;
    return request;
  }, []);
  const needsSnapshot = !!findPage(pageId)?.notion;
  useEffect(() => {
    if (native) void invoke('notion_active', { active: needsSnapshot }).catch(() => {});
    if (needsSnapshot) void refresh();
  }, [refresh, needsSnapshot]);
  // The Notion backend can sleep while the console is hidden.
  useEffect(() => {
    if (!native || !needsSnapshot) return;
    const off = getCurrentWindow().onFocusChanged(({ payload: focused }) => { if (focused) void refresh(); });
    return () => { void off.then(stop => stop()); };
  }, [refresh, needsSnapshot]);
  const enter = useCallback<Navigate>((id, target) => {
    setDestination(target);
    setPageId(id);
  }, []);
  const navigate = useCallback<Navigate>((id, target) => {
    const next = findPage(id);
    if (!next || (next.id === current.current && !target)) return;
    if (content.current?.querySelector('[data-notion-dirty="true"]')) {
      setLeaving({ id: next.id, target });
      leaveDialog.current?.showModal();
      return;
    }
    enter(next.id, target);
  }, [enter]);
  // The pet can open the console on a specific page.
  useEffect(() => {
    if (!native) return;
    let alive = true, navigated = false;
    const off = listen<string>('console://navigate', event => {
      if (alive) { navigated = true; navigate(event.payload); }
    });
    void off.then(() => alive ? invoke<string | null>('console_ready') : null).then(id => {
      if (alive && !navigated) navigate(id && findPage(id) ? id : 'Home');
    }).catch(() => { if (alive && !navigated) navigate('Home'); });
    const close = getCurrentWindow().onCloseRequested(async event => {
      event.preventDefault();
      if (!alive) return;
      // Keep approval/retry keys, OAuth dialogs, client configuration and unsent clipboard text.
      const preserve = !!document.querySelector('dialog[open]:not(.quick-dialog,.pet-detail), [role="dialog"], [data-preserve="true"], [data-notion-dirty="true"]') ||
        Array.from(document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('.shelf textarea, input[type="password"]'))
          .some(input => !input.readOnly && !!input.value);
      await invoke('console_close', { page: current.current, preserve });
    });
    return () => { alive = false; void off.then(stop => stop()); void close.then(stop => stop()); };
  }, [navigate]);

  const page = findPage(pageId) ?? pages[0];
  if (!pageId) return <div className="desktop-frame"><TitleBar page="正在打开…" /></div>;
  const ctx: ConsoleContext = { notion: { data, error, loading, refresh }, desktop, navigate, destination };
  return <div className="desktop-frame" onKeyDown={cycleDialogFocus}>
    <TitleBar page={page.label} />
    <div className="app-shell">
      <aside><Navigation current={page.id} navigate={navigate} /></aside>
      <main ref={content} id="main-content" className={page.notion ? 'notion-view' : undefined}>
        <header className="page-header">
          <div><h1>{page.label}</h1><p>{page.hint}</p></div>
          {page.actions ? <div className="page-actions">{page.actions(ctx)}</div> : null}
        </header>
        {page.id !== 'Settings' ? <UpdateNotice desktop={desktop} onOpen={() => navigate('Settings')} /> : null}
        <PageBody page={page} ctx={ctx} />
      </main>
    </div>
    <dialog ref={leaveDialog} className="connection-dialog" aria-labelledby="leave-title" onClose={() => setLeaving(undefined)}>
      <h2 id="leave-title">离开当前页面？</h2>
      <p>尚未提交的输入和待核对的结果会从当前页面清除。已发送的请求不会取消。</p>
      <div className="dialog-actions"><button autoFocus onClick={() => leaveDialog.current?.close()}>继续编辑</button>
        <button onClick={() => { leaveDialog.current?.close(); if (leaving) enter(leaving.id, leaving.target); }}>放弃并离开</button></div>
    </dialog>
  </div>;
}

function Navigation({ current, navigate }: { current: string; navigate: (id: string) => void }) {
  const order: ConsolePage['group'][] = ['main', 'notion', 'system'];
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const term = query.trim().toLowerCase();
  const titleMatch = (p: ConsolePage) => [p.label, p.id].some(text => text.toLowerCase().includes(term));
  const results = pages.filter(p => titleMatch(p) || [p.hint, groups[p.group]].join(' ').toLowerCase().includes(term))
    .sort((a, b) => Number(titleMatch(b)) - Number(titleMatch(a)));
  function open() {
    if (document.querySelector('dialog[open]')) return;
    setQuery('');
    setActive(0);
    dialog.current?.showModal();
    dialog.current?.querySelector('input')?.focus();
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key.toLowerCase() === 'k' && !event.isComposing) { event.preventDefault(); open(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  function go(id: string) { dialog.current?.close(); navigate(id); }
  useEffect(() => { dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [query, active]);
  return <>
  <button className="quick-open" title="查找页面 (Ctrl+K)" aria-label="查找页面" aria-keyshortcuts="Control+k" onClick={open}>
    <NavIcon name="Search"/><span>查找页面</span><kbd>Ctrl K</kbd>
  </button>
  <dialog className="quick-dialog" ref={dialog} aria-label="查找页面" onClick={e => { if (e.target === dialog.current) dialog.current?.close(); }}>
    <div className="quick-field"><NavIcon name="Search"/>
    <input role="combobox" aria-label="搜索功能" placeholder="搜索页面或功能" value={query} aria-expanded="true"
      aria-controls="page-results" aria-activedescendant={results[active] ? 'go-' + results[active].id : undefined}
      onChange={e => { setQuery(e.currentTarget.value); setActive(0); }} onKeyDown={e => {
        if (e.nativeEvent.isComposing || !results.length) return;
        if (e.key === 'Enter' && results[active]) go(results[active].id);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          setActive(i => (i + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
        }
      }} /><button className="ghost" onClick={() => dialog.current?.close()}>取消</button></div>
    <div role="listbox" id="page-results" aria-label="匹配的页面">{results.map((p,i) =>
      <button key={p.id} id={'go-' + p.id} role="option" aria-selected={active === i} tabIndex={-1} onClick={() => go(p.id)}>
        <NavIcon name={p.id}/>{p.label}<small>{p.hint}</small>
      </button>)}</div>
    {!results.length && <p className="empty" role="status">没有匹配的页面</p>}
  </dialog>
  <nav aria-label="主导航">{order.map(group => <div key={group} className={`nav-group nav-${group}`}>
    {groups[group] ? <div className="nav-group-label">{groups[group]}</div> : null}
    {pages.filter(p => p.group === group).map(p => <button key={p.id} aria-label={p.label} title={p.label} aria-current={p.id === current ? 'page' : undefined}
      className={p.id === current ? 'selected' : ''} onClick={() => navigate(p.id)}><NavIcon name={p.id} /><span>{p.label}</span></button>)}
  </div>)}</nav></>;
}

function PageBody({ page, ctx }: { page: ConsolePage; ctx: ConsoleContext }) {
  const { notion } = ctx;
  if (page.notion && !notion.data) {
    if (notion.error) return <div role="alert" className="callout error"><h2>Notion 后端暂时不可用</h2><p>{notion.error}</p>
      <button onClick={() => void notion.refresh()}>重试</button></div>;
    return <p role="status" className="loading">正在连接 Notion 后端…</p>;
  }
  return <>{page.notion && notion.error && <div className="notice" role="alert">
    刷新失败，正在显示上次读取的内容。请重新连接后再提交更改。
    <button onClick={() => void notion.refresh()}>重新连接</button></div>}
    {page.render(ctx)}{page.notion && notion.data
    ? <div className="snapshot-time">更新于 {new Date(notion.data.captured_at).toLocaleTimeString('zh-CN')}</div> : null}</>;
}
