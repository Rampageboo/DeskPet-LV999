import { useCallback, useEffect, useRef, useState } from 'react';
import type { Snapshot } from '../../../packages/contracts/src/index.js';
import { getSnapshot } from './ipc/backend.js';
import { Dashboard } from './screens/Dashboard.js';
import { Workspaces } from './screens/Workspaces.js';
import { MigrationManager, ActivityLogs, Settings } from './screens/OtherScreens.js';
import { AIClients } from './screens/AIClients.js';
import { ProjectRouting } from './screens/ProjectRouting.js';
import { NavIcon } from './components/NavIcon.js';
import { Content } from './screens/Content.js';
import {TitleBar} from './components/TitleBar.js';
import {useDesktopFeatures,UpdateNotice} from './components/DesktopSettings.js';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ShelfPage } from './features/shelf/ShelfPage.js';

const pages = [
  ['Dashboard', '⌂', 'Your Notion connections, in one place.'],
  ['Shelf', '▤', 'LAN file shelf: share, pair, pull.'],
  ['Workspaces', '▱', 'Separate connections. Verified identities.'],
  ['Routing', '⑂', 'One clear destination for every project.'],
  ['Content', '▤', 'Create and edit content in an explicit Workspace.'],
  ['Clients', '♧', 'Connect your AI tools to the same backend.'],
  ['Migration', '⇄', 'Move forward without losing the source.'],
  ['Logs', '▤', 'See what happened and what needs attention.'],
  ['Settings', '⚙', 'Your local service and security settings.'],
];
export function App() {
  const desktop=useDesktopFeatures();
  const [page, setPage] = useState('Dashboard');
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
    if (!('__TAURI_INTERNALS__' in window)) return;
    const off = getCurrentWindow().onFocusChanged(({ payload: focused }) => { if (focused) void refresh(); });
    return () => { void off.then(stop => stop()); };
  }, [refresh]);
  // The pet can open the console on a specific page.
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    const off = listen<string>('console://navigate', event => { if (pages.some(([name]) => name === event.payload)) setPage(event.payload); });
    return () => { void off.then(stop => stop()); };
  }, []);
  // Shelf runs on its own engine, so it works even when the Notion backend is unavailable.
  const standalone = page === 'Shelf';
  let content;
  if (data) {
    switch (page) {
      case 'Dashboard': content = <Dashboard data={data} navigate={setPage} />; break;
      case 'Workspaces': content = <Workspaces data={data} refresh={refresh} />; break;
      case 'Routing': content = <ProjectRouting data={data} refresh={refresh} />; break;
      case 'Content': content = <Content data={data} refresh={refresh} />; break;
      case 'Clients': content = <AIClients data={data} />; break;
      case 'Migration': content = <MigrationManager data={data} />; break;
      case 'Logs': content = <ActivityLogs data={data} />; break;
      case 'Settings': content = <Settings data={data} desktop={desktop}/>; break;
    }
  }
  return <div className="desktop-frame"><TitleBar page={page}/><div className="app-shell"><aside><div className="brand">LV999</div><nav aria-label="Main navigation">{pages.map(([name]) => <button key={name} aria-current={page === name ? 'page' : undefined} className={page === name ? 'selected' : ''} onClick={() => setPage(name)}><NavIcon name={name} />{name}</button>)}</nav></aside><main id="main-content"><header><h1>{page}</h1>{standalone ? null : <button className="primary" disabled={loading} onClick={() => void refresh()}><span aria-hidden="true">↻</span> {loading ? 'Checking…' : 'Refresh'}</button>}</header>{standalone?<ShelfPage/>:null}{!standalone&&page!=='Settings'?<UpdateNotice desktop={desktop} onOpen={()=>setPage('Settings')}/>:null}{!standalone&&error ? <div role="alert" className="backend-error"><h2>Backend unavailable</h2><p>{error}</p></div> : null}{standalone ? null : !data && !error ? <p role="status">Loading…</p> : content}{!standalone&&data ? <div className="snapshot-time">{new Date(data.captured_at).toLocaleTimeString()}</div> : null}</main></div></div>;
}
