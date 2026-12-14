import { eventName } from '../features/notion/labels.js';
import type { ConsoleContext } from './pages.js';
import { NavIcon } from '../components/NavIcon.js';
import { isLow, kindIcon, stripDevices, knownPercent, levelText } from '../features/battery/rules.js';
import { Companion } from '../pet/PetPage.js';
import { useBattery } from '../features/battery/useBattery.js';
import { useShelf } from '../features/shelf/useShelf.js';
import { isDownloading } from '../features/shelf/format.js';

/** Overview: one card per module, each linking to its page. */
export function Home({ ctx }: { ctx: ConsoleContext }) {
  return <><Companion open={() => ctx.navigate('Pet')} /><div className="home-grid">
    <BatteryCard open={() => ctx.navigate('Battery')} />
    <ShelfCard open={() => ctx.navigate('Shelf')} />
    <NotionCard ctx={ctx} />
  </div></>;
}

function Card({ icon, title, action, wide, children }: { icon: string; title: string; action?: { label: string; run: () => void }; wide?: boolean; children: React.ReactNode }) {
  return <section className={`card${wide ? ' card-wide' : ''}`}>
    <div className="card-head"><span className="card-icon"><NavIcon name={icon} /></span><h2>{title}</h2>
      {action ? <button className="ghost" onClick={action.run}>{action.label} ›</button> : null}</div>
    {children}
  </section>;
}

function BatteryCard({ open }: { open: () => void }) {
  const reading = useBattery();
  const devices = stripDevices(reading.devices ?? []).sort((a,b) => Number(isLow(b)) - Number(isLow(a)) || Number(a.asleep) - Number(b.asleep));
  return <Card icon="Battery" title="设备电量" action={{ label: '全部', run: open }}>
    {reading.error ? <p className="card-note">{reading.error}</p>
      : !reading.devices ? <p className="card-note">{reading.pending ? '读取中…' : '尚未读取。打开「设备电量」可立即查看。'}</p>
      : !devices.length ? <p className="card-note">{reading.devices.some(d => d.connected) ? '设备已连接，暂未获取电量。' : '现在没有连接的无线设备。'}</p>
      : <ul className="meter-list">{devices.slice(0, 4).map(d => <li key={d.key} className={isLow(d) ? 'low' : d.charging ? 'charging' : ''}>
          <span className="meter-icon" aria-hidden="true">{kindIcon[d.kind]}</span>
          <span className="meter-name" title={d.name}>{d.name}</span>
          <span className="meter-value">{d.asleep ? '休眠' : (d.charging ? '⚡' : '') + levelText(d)}</span>
          {!d.asleep && knownPercent(d) && <span className="meter"><i style={{ width: `${d.percent}%` }} /></span>}
        </li>)}</ul>}
  </Card>;
}

function ShelfCard({ open }: { open: () => void }) {
  const { status, state } = useShelf();
  const online = state?.devices.filter(d => d.online) ?? [];
  const waiting = online.filter(d => d.paired).reduce((sum, d) => sum + d.files.length, 0);
  const active = state?.transfers.filter(t => isDownloading(t.status)).length ?? 0;
  return <Card icon="Shelf" title="文件架" action={{ label: '打开', run: open }}>
    {status.state !== 'ready' || !state
      ? <p className="card-note">{status.state === 'starting' ? '正在启动…' : status.code === 'already_running' ? '独立版 LocalShelf 正在运行，先退出它。' : status.message ?? '暂时不可用'}</p>
      : <>
        <dl className="stats">
          <div><dt>我分享的</dt><dd>{state.shelf.length}</dd></div>
          <div><dt>附近在线</dt><dd>{online.length}</dd></div>
          <div><dt>可以拉取</dt><dd>{waiting}</dd></div>
        </dl>
        <p className="card-note">{active ? `${active} 个传输进行中` : '把文件拖到桌宠身上就能上架'}</p>
      </>}
  </Card>;
}

function NotionCard({ ctx }: { ctx: ConsoleContext }) {
  const { data, error, loading, refresh } = ctx.notion;
  const connected = data?.workspaces.filter(w => w.status === 'Connected').length ?? 0;
  return <Card wide icon="Workspaces" title="Notion" action={{ label: '管理工作区', run: () => ctx.navigate('Workspaces') }}>
    <div className="notion-home">
      <div>
        {data ? <dl className="stats">
          <div><dt>已验证工作区</dt><dd>{connected} / {data.workspaces.length}</dd></div>
          <div><dt>项目路由</dt><dd>{data.projects.length}</dd></div>
          <div><dt>可写工作区</dt><dd>{data.workspaces.filter(w=>w.write_enabled).length}</dd></div>
        </dl> : <p>连接工作区后，可按项目打开页面，或为 AI 客户端配置独立权限。</p>}
        <p className="card-note" role="status">{error ? '管理服务暂不可用，其他桌面功能不受影响。'
          : loading ? '正在读取本地状态…' : data ? '上次读取于 ' + new Date(data.captured_at).toLocaleTimeString('zh-CN') : '打开 Notion 功能时才读取连接状态。'}</p>
      </div>
      <div className="workspace-actions">
        <button disabled={loading} onClick={() => void refresh()}>{error ? '重新连接' : data ? '刷新状态' : '读取状态'}</button>
        <button onClick={() => ctx.navigate('Content')}>浏览内容</button>
        <button onClick={() => ctx.navigate('Clients')}>AI 客户端</button>
      </div>
    </div>
    {!!data?.activity.length && <div className="recent-activity"><div><strong>最近活动</strong>
      <button className="ghost" onClick={() => ctx.navigate('Logs')}>查看日志 ›</button></div>
      <ul className="timeline">{data.activity.slice(0, 3).map((event,i) => <li key={event.time + i} className={event.level}>
        <span>{eventName(event.action)}</span><time>{new Date(event.time).toLocaleTimeString('zh-CN')}</time></li>)}</ul>
    </div>}
  </Card>;
}
