import { useState } from 'react';
import type { Snapshot, MigrationSnapshotView } from '../../../../packages/contracts/src/index.js';
import { EmptyState } from '../components/Primitives.js';
import { DesktopSettings, type DesktopFeatures } from '../components/DesktopSettings.js';
import { eventName, dateTime } from '../features/notion/labels.js';
import type { NotionState, Destination } from '../console/pages.js';
import { PetZoomCard } from '../pet/PetZoom.js';

const migrationWarnings: Record<string, string> = {
  COMMENTS_UNAVAILABLE: '无法读取评论，备份可能缺少评论。',
  HISTORY_RETAINED_AT_SOURCE: '原作者和历史记录保留在来源工作区。',
  UNSUPPORTED_BLOCK: '部分内容块需要手动处理。',
  SOURCE_ITEMS_NEED_REVIEW: '部分来源内容需要复核。',
  VIEWS_UNAVAILABLE: '无法读取部分已保存的视图。',
  FILE_BYTES_REQUIRE_BACKUP: '附件原文件仍需单独备份。',
};

function workspaceName(data: Snapshot, id: string) {
  const w = data.workspaces.find(w => w.id === id);
  return w?.label || w?.verified_name || id;
}

export function BackupDetails({ job, data }: { job: MigrationSnapshotView; data: Snapshot }) {
  return <details className="n-details backup-info">
    <summary>加密备份 · {job.route_current ? '待复核' : '路由已变更'} · {dateTime(job.captured_at)}</summary>
    <p>{workspaceName(data,job.source_workspace_id)} → {workspaceName(data,job.target_workspace_id)}</p>
    {!job.route_current && <p className="form-error">备份时的路由与当前目标不同，请核对根页面和版本。</p>}
    <dl className="migration-counts">{Object.entries({页面:job.counts.pages,内容块:job.counts.blocks,记录:job.counts.records,
      数据库:job.counts.databases,问题:job.counts.issues,发布:job.counts.releases}).map(([label,count]) =>
      <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
    {job.warnings.length>0 && <ul>{job.warnings.map(w => <li key={w}>{migrationWarnings[w] ?? w}</li>)}</ul>}
    <dl><dt>项目标识</dt><dd>{job.project_key}</dd><dt>备份时路由版本</dt><dd>{job.route_revision}</dd>
      <dt>根页面</dt><dd className="mono">{job.root_page_id}</dd><dt>数据源</dt><dd>{job.counts.data_sources}</dd>
      <dt>已保存视图</dt><dd>{job.counts.views}</dd><dt>文件</dt><dd>{job.counts.files}</dd>
      <dt>快照 SHA-256</dt><dd className="mono">{job.snapshot_sha256}</dd></dl>
    <p className="field-hint">登记时已校验加密备份。此处只读，不执行迁移。</p>
  </details>;
}

export function ActivityLogs({ data, destination }: { data: Snapshot; destination?: Destination }) {
  const [query, setQuery] = useState('');
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [workspace, setWorkspace] = useState(destination?.workspaceId ?? '');
  if (!data.activity.length) return <EmptyState title="暂无活动日志">完成一次连接或验证后，事件会显示在这里。</EmptyState>;
  const ids = Array.from(new Set(data.activity.flatMap(event => event.workspace_id ? [event.workspace_id] : [])));
  const events = data.activity.filter(e => (!onlyErrors || e.level === 'error') && (!workspace || e.workspace_id === workspace)
    && [eventName(e.action), e.action, e.code, e.workspace_id, e.workspace_id && workspaceName(data, e.workspace_id)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="find-toolbar">
      <input type="search" aria-label="搜索活动日志" placeholder="搜索事件、工作区或代码" value={query} onChange={e => setQuery(e.currentTarget.value)}/>
      <select aria-label="按工作区筛选" value={workspace} onChange={e => setWorkspace(e.currentTarget.value)}>
        <option value="">全部工作区</option>
        {ids.map(id => <option key={id} value={id}>{workspaceName(data, id)}</option>)}
        {workspace && !ids.includes(workspace) && <option value={workspace}>{workspaceName(data, workspace)}</option>}
      </select>
      <label><input type="checkbox" checked={onlyErrors} onChange={e => setOnlyErrors(e.currentTarget.checked)}/> 仅错误</label>
      <span role="status">{events.length} / {data.activity.length} 条</span>
    </div>
    {!events.length ? <EmptyState title="没有匹配的日志"/> : <div className="log-table" role="region" aria-label="活动日志" tabIndex={0}><table>
      <thead><tr><th>时间</th><th>事件</th><th>工作区</th><th>级别</th><th>代码</th></tr></thead>
      <tbody>{events.map((event, i) => <tr key={event.time + '-' + i}>
        <td>{dateTime(event.time)}</td><td title={event.action}>{eventName(event.action)}</td>
        <td title={event.workspace_id ?? undefined}>{event.workspace_id ? workspaceName(data, event.workspace_id) : '—'}</td>
        <td className={event.level}>{event.level === 'error' ? '错误' : '信息'}</td><td className="mono">{event.code}</td></tr>)}</tbody>
    </table></div>}
  </>;
}

export function Settings({ notion, desktop }: { notion: NotionState; desktop: DesktopFeatures }) {
  const { data } = notion;
  return <>
    <section className="card"><h2>DeskPet LV999</h2><dl className="settings-list">
      <dt>版本</dt><dd>{desktop.info?.version ?? data?.app_version ?? '—'}</dd>
      {data && <><dt>数据目录</dt><dd className="mono">{data.settings.data_dir}</dd>
        <dt>Notion 远程访问</dt><dd>{data.settings.remote_enabled ? '开' : '关'}</dd></>}
    </dl></section>
    <PetZoomCard/>
    <div className="card"><DesktopSettings desktop={desktop}/></div>
    {!data ? <div className="card"><h2>Notion 诊断</h2>
      {notion.error ? <><p role="alert">{notion.error}</p>
        <button disabled={notion.loading} onClick={() => void notion.refresh()}>重新连接</button></> : <button disabled={notion.loading} onClick={() => void notion.refresh()}>{notion.loading ? '正在读取…' : '读取诊断'}</button>}</div>
    : <details className="settings-diagnostics"><summary>诊断信息 · {data.diagnostics.filter(d => d.status === 'pass').length} / {data.diagnostics.length} 项正常</summary>
      <div className="n-row"><p>上次读取 {dateTime(data.captured_at)}</p><button disabled={notion.loading} onClick={() => void notion.refresh()}>刷新诊断</button></div>
      {notion.error && <p role="alert">刷新失败，显示上次诊断结果。</p>}
      <dl className="settings-list"><dt>应用 ID</dt><dd className="mono">{data.app_id}</dd><dt>运行时</dt><dd>{data.backend.node}</dd>
        <dt>可执行文件</dt><dd className="mono">{data.backend.executable}</dd><dt>Notion API</dt><dd>{data.settings.api_version}</dd></dl>
      <div className="checks">{data.diagnostics.map(check => <div className="check" key={check.key}><strong>{({runtime:'本地运行时',vault:'Windows 凭据',notion:'工作区连接',transport:'管理通道',webview:'桌面界面'} as Record<string,string>)[check.key] ?? check.label}</strong>
        <span className={'check-symbol ' + check.status} aria-label={check.status}>{check.status === 'pass' ? '✓' : check.status === 'error' ? '!' : '—'}</span>
        <span title={check.detail}>{check.key==='vault' ? check.status==='pass' ? '凭据管理器可用' : '凭据管理器不可用' : check.key==='notion' ? (data.workspaces.filter(w=>w.status==='Connected').length+' / '+data.workspaces.length+' 个工作区已验证') : check.key==='transport' ? '本地进程管道，浏览器回调仅在授权时监听' : check.key==='webview' ? '已连接 Windows WebView2' : check.detail}</span></div>)}</div></details>}
  </>;
}
