import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { Snapshot } from '../../../packages/contracts/src/index.js';
import { getSnapshot } from './ipc/backend.js';
import { NavIcon } from './components/NavIcon.js';
import { TitleBar } from './components/TitleBar.js';
import { useDesktopFeatures, UpdateNotice } from './components/DesktopSettings.js';
import { findPage, groups, pages, type ConsoleContext, type ConsolePage } from './console/pages.js';

const native = '__TAURI_INTERNALS__' in window;

/** Console shell: navigation, header and the Notion snapshot shared by the Notion pages. */
export function App() {
  const desktop = useDesktopFeatures();
  const [pageId, setPageId] = useState('Home');
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef<Promise<void> | null>(null);
  const refresh = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    setLoading(true);
    const request = getSnapshot().then(snapshot => { setData(snapshot); setError(null); })
      .catch(error => { setError(error instanceof Error ? error.message : String(error)); setData(null); })
      .finally(() => { setLoading(false); inFlight.current = null; });
    inFlight.current = request;
    return request;
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  // The Notion backend stops while the console is closed; coming back to the console refreshes (and restarts it).
  useEffect(() => {
    if (!native) return;
    const off = getCurrentWindow().onFocusChanged(({ payload: focused }) => { if (focused) void refresh(); });
    return () => { void off.then(stop => stop()); };
  }, [refresh]);
  const navigate = useCallback((id: string) => { const page = findPage(id); if (page) setPageId(page.id); }, []);
  // The pet can open the console on a specific page.
  useEffect(() => {
    if (!native) return;
    const off = listen<string>('console://navigate', event => navigate(event.payload));
    return () => { void off.then(stop => stop()); };
  }, [navigate]);

  const page = findPage(pageId) ?? pages[0];
  const ctx: ConsoleContext = { notion: { data, error, loading, refresh }, desktop, navigate };
  return <div className="desktop-frame">
    <TitleBar page={page.label} />
    <div className="app-shell">
      <aside><Navigation current={page.id} navigate={navigate} /></aside>
      <main id="main-content">
        <header className="page-header">
          <div><h1>{page.label}</h1><p>{page.hint}</p></div>
          {page.actions ? <div className="page-actions">{page.actions(ctx)}</div> : null}
        </header>
        {page.id !== 'Settings' ? <UpdateNotice desktop={desktop} onOpen={() => navigate('Settings')} /> : null}
        <PageBody page={page} ctx={ctx} />
      </main>
    </div>
  </div>;
}

function Navigation({ current, navigate }: { current: string; navigate: (id: string) => void }) {
  const order: ConsolePage['group'][] = ['main', 'notion', 'system'];
  return <nav aria-label="主导航">{order.map(group => <div key={group} className={`nav-group nav-${group}`}>
    {groups[group] ? <div className="nav-group-label">{groups[group]}</div> : null}
    {pages.filter(p => p.group === group).map(p => <button key={p.id} aria-current={p.id === current ? 'page' : undefined}
      className={p.id === current ? 'selected' : ''} onClick={() => navigate(p.id)}><NavIcon name={p.id} /><span>{p.label}</span></button>)}
  </div>)}</nav>;
}

function PageBody({ page, ctx }: { page: ConsolePage; ctx: ConsoleContext }) {
  const { notion } = ctx;
  if (page.notion && !notion.data) {
    if (notion.error) return <div role="alert" className="callout error"><h2>Notion 后端暂时不可用</h2><p>{notion.error}</p>
      <button onClick={() => void notion.refresh()}>重试</button></div>;
    return <p role="status" className="loading">正在连接 Notion 后端…</p>;
  }
  return <>{page.render(ctx)}{page.notion && notion.data
    ? <div className="snapshot-time">更新于 {new Date(notion.data.captured_at).toLocaleTimeString()}</div> : null}</>;
}
