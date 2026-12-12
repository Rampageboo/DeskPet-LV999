import { useState } from 'react';
import type { Snapshot } from '../../../../packages/contracts/src/index.js';
import { EmptyState } from '../components/Primitives.js';
import { DesktopSettings, type DesktopFeatures } from '../components/DesktopSettings.js';
import type { NotionState } from '../console/pages.js';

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
  return w?.verified_name || w?.label || id;
}

export function MigrationManager({ data }: { data: Snapshot }) {
  const [query, setQuery] = useState('');
  const [changed, setChanged] = useState(false);
  if (!data.jobs.length) return <EmptyState title="暂无迁移快照">创建备份后，可在这里检查项目路径、快照校验值和需要手动处理的内容。</EmptyState>;
  const name = (id: string) => workspaceName(data, id);
  const title = (key: string) => data.projects.find(p => p.project_key === key)?.name ?? key;
  const jobs = data.jobs.filter(job => (!changed || !job.route_current) &&
    [title(job.project_key), job.project_key, name(job.source_workspace_id), name(job.target_workspace_id), job.snapshot_sha256]
      .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="find-toolbar">
      <input type="search" placeholder="搜索项目、工作区或 SHA-256" aria-label="搜索迁移快照" value={query} onChange={e => setQuery(e.currentTarget.value)}/>
      <label><input type="checkbox" checked={changed} onChange={e => setChanged(e.currentTarget.checked)}/> 仅路由变更</label>
      <span role="status">{jobs.length} / {data.jobs.length} 份</span>
    </div>
    {!jobs.length && <EmptyState title="没有匹配的迁移快照"/>}
    <div className="migration-grid">{jobs.map(job => <section className="migration-card" key={job.id}>
      <div className="migration-card-heading"><div><h2>{title(job.project_key)}</h2>
        <span>{name(job.source_workspace_id)} → {name(job.target_workspace_id)}</span></div>
        <strong className={job.route_current ? 'review' : 'route-alert'}>{job.route_current ? '待复核' : '路由已变更'}</strong></div>
      {!job.route_current && <p className="form-error">当前项目路由与备份时不同，请重新检查目标位置。</p>}
      <dl className="migration-counts">{Object.entries({页面:job.counts.pages,内容块:job.counts.blocks,记录:job.counts.records,
        数据库:job.counts.databases,问题:job.counts.issues,发布:job.counts.releases}).map(([label,count]) =>
        <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
      <p className="migration-backup">加密备份已验证 · {new Date(job.captured_at).toLocaleString()}</p>
      <details><summary>查看详情 · {job.warnings.length} 项提醒</summary>
        <ul>{job.warnings.map(warning => <li key={warning}>{migrationWarnings[warning] ?? warning}</li>)}</ul>
        <dl className="settings-list"><dt>项目标识</dt><dd>{job.project_key}</dd><dt>路由版本</dt><dd>{job.route_revision}</dd>
          <dt>根页面</dt><dd className="mono">{job.root_page_id}</dd><dt>数据源</dt><dd>{job.counts.data_sources}</dd>
          <dt>保存的视图</dt><dd>{job.counts.views}</dd><dt>文件</dt><dd>{job.counts.files}</dd>
          <dt>快照 SHA-256</dt><dd className="mono">{job.snapshot_sha256}</dd></dl>
      </details>
    </section>)}</div>
  </>;
}

export function ActivityLogs({ data }: { data: Snapshot }) {
  const [query, setQuery] = useState('');
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [workspace, setWorkspace] = useState('');
  if (!data.activity.length) return <EmptyState title="暂无活动日志">完成一次连接或验证后，事件会显示在这里。</EmptyState>;
  const ids = Array.from(new Set(data.activity.flatMap(event => event.workspace_id ? [event.workspace_id] : [])));
  const events = data.activity.filter(e => (!onlyErrors || e.level === 'error') && (!workspace || e.workspace_id === workspace)
    && [e.action, e.code, e.workspace_id, e.workspace_id && workspaceName(data, e.workspace_id)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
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
    {!events.length ? <EmptyState title="没有匹配的日志"/> : <div className="log-table"><table>
      <thead><tr><th>时间</th><th>事件</th><th>工作区</th><th>级别</th><th>代码</th></tr></thead>
      <tbody>{events.map((event, i) => <tr key={event.time + '-' + i}>
        <td>{new Date(event.time).toLocaleString()}</td><td>{event.action}</td>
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
    <div className="card"><DesktopSettings desktop={desktop}/></div>
    {!data ? <div className="card"><h2>Notion 诊断</h2>
      {notion.error ? <><p role="alert">{notion.error}</p>
        <button disabled={notion.loading} onClick={() => void notion.refresh()}>重新连接</button></> : <p role="status">正在连接…</p>}</div>
    : <details className="settings-diagnostics"><summary>诊断信息 · {data.diagnostics.filter(d => d.status === 'pass').length} / {data.diagnostics.length} 项正常</summary>
      <dl className="settings-list"><dt>应用 ID</dt><dd className="mono">{data.app_id}</dd><dt>运行时</dt><dd>{data.backend.node}</dd>
        <dt>可执行文件</dt><dd className="mono">{data.backend.executable}</dd><dt>Notion API</dt><dd>{data.settings.api_version}</dd></dl>
      <div className="checks">{data.diagnostics.map(check => <div className="check" key={check.key}><strong>{check.label}</strong>
        <span className={'check-symbol ' + check.status} aria-label={check.status}>{check.status === 'pass' ? '✓' : check.status === 'error' ? '!' : '—'}</span>
        <span>{check.detail}</span></div>)}</div></details>}
  </>;
}
