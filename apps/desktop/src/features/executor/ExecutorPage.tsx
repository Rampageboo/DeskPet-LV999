import { useCallback, useEffect, useState, type FormEvent } from 'react';
import * as api from './api.js';
import type { ExecutorStatus, JobView, Registration } from './api.js';
import { formatBytes } from '../shelf/format.js';
import './executor.css';

const states: Record<JobView['status'], string> = {
  queued: '排队中', running: '运行中', completed: '已完成', failed: '失败', cancelled: '已停止', timeout: '超时', interrupted: '意外中断',
};
const message = (error: unknown) => typeof error === 'string' ? error : error instanceof Error ? error.message : '操作失败，请重试。';

export function duration(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds % 3600 / 60)} 分`;
}
/** Only real byte counts are shown; a job without them has no progress figure. */
export function progressText(job: JobView): string {
  const p = job.progress;
  if (!p || typeof p.done_bytes !== 'number') return '—';
  const speed = job.status === 'running' && p.bytes_per_second ? ` · ${formatBytes(p.bytes_per_second)}/s` : '';
  const phase = p.phase === 'verifying' ? ' · 校验中' : '';
  return p.total_bytes ? `${Math.floor(p.done_bytes / p.total_bytes * 100)}%（${formatBytes(p.done_bytes)} / ${formatBytes(p.total_bytes)}）${speed}${phase}` : `${formatBytes(p.done_bytes)}${speed}${phase}`;
}

/** What Claude is running on this computer, with the controls the Owner keeps: stop, roots, confirmation, registration. */
export function ExecutorPage() {
  const [status, setStatus] = useState<ExecutorStatus | null>(null);
  const [client, setClient] = useState<Registration | null>(null);
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => { try { setStatus(await api.executorStatus()); setError(null); } catch (e) { setError(message(e)); } }, []);
  useEffect(() => {
    void refresh();
    api.registration().then(setClient, () => {});
    api.tokenStored().then(setHasToken, () => {});
  }, [refresh]);
  const live = Boolean(status?.jobs.some(j => j.status === 'running' || j.status === 'queued') || status?.pending_approvals.length);
  // Poll only while something is in flight; an idle page costs nothing.
  useEffect(() => { if (!live) return; const timer = window.setInterval(() => void refresh(), 3000); return () => window.clearInterval(timer); }, [live, refresh]);
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try { await action(); await refresh(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };
  const addRoot = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget, data = new FormData(form);
    void act(async () => { await api.setRoot(String(data.get('name')).trim(), String(data.get('path')).trim()); form.reset(); });
  };
  const saveToken = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget, token = String(new FormData(form).get('token')).trim();
    form.reset();
    if (token) void act(async () => { await api.saveToken(token); setHasToken(true); });
  };
  if (!status) return <section className="executor-page">{error ? <div className="callout error" role="alert"><h2>执行器暂时不可用</h2><p>{error}</p><button onClick={() => void refresh()}>重试</button></div> : <p className="executor-empty">正在读取…</p>}</section>;
  return <section className="executor-page" aria-label="本机执行器">
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    {status.halted ? <div className="callout error" role="alert"><h2>已停止所有任务</h2>
      <p>Claude 发来的新请求会被拒绝，直到你在这里恢复。</p><button disabled={busy} onClick={() => void act(api.resume)}>恢复执行</button></div> : null}
    <section className="card executor-head">
      <div><h2>这台电脑：{status.machine_id}</h2><p>Claude 通过桌面应用在这台电脑上执行命令、管理任务和文件。关闭控制台或桌宠不会中断任务。</p></div>
      <button className="executor-stop" disabled={busy || status.halted} onClick={() => void act(api.stopAll)}>停止所有任务</button>
    </section>
    {status.pending_approvals.length ? <section className="card"><h2>等待你确认</h2>
      {status.pending_approvals.map(a => <p key={a.id} className="executor-pending">{a.summary}</p>)}
      <p className="executor-empty">确认窗口已在这台电脑上弹出；不处理会在两分钟后自动拒绝。</p></section> : null}
    <section className="card"><h2>任务</h2>
      {status.jobs.length ? <table><thead><tr><th>名称</th><th>状态</th><th>用时</th><th>进度</th><th></th></tr></thead><tbody>
        {status.jobs.map(job => <tr key={job.job_id}>
          <td title={job.error ?? undefined}>{job.name}</td>
          <td className={`executor-state ${['failed', 'timeout', 'interrupted'].includes(job.status) ? 'bad' : job.status === 'running' ? 'live' : ''}`}>
            {states[job.status]}{job.status === 'failed' && job.exit_code !== null ? `（退出码 ${job.exit_code}）` : ''}</td>
          <td className="numeric">{duration(job.elapsed_seconds)}</td>
          <td className="numeric">{progressText(job)}</td>
          <td>{job.status === 'running' || job.status === 'queued' ? <button className="ghost" disabled={busy} onClick={() => void act(() => api.stopJob(job.job_id))}>停止</button> : null}</td>
        </tr>)}</tbody></table> : <p className="executor-empty">还没有任务。Claude 启动的后台任务、复制和下载会出现在这里。</p>}
    </section>
    <section className="card"><h2>逻辑路径</h2>
      {status.roots.length ? <table><thead><tr><th>名称</th><th>位置</th><th>状态</th><th></th></tr></thead><tbody>
        {status.roots.map(root => <tr key={root.name}><td>{root.name}</td><td>{root.path}</td>
          <td className={`executor-state ${root.available ? '' : 'bad'}`}>{root.available ? `可用，剩余 ${formatBytes(root.free_bytes ?? 0)}` : '连接不上，请检查盘符或网络共享'}</td>
          <td><button className="ghost" disabled={busy} onClick={() => void act(() => api.removeRoot(root.name))}>移除</button></td></tr>)}</tbody></table>
        : <p className="executor-empty">还没有逻辑路径。添加后 Claude 可以写 MODELS:/Anima 这样的路径，不用关心每台电脑的盘符。</p>}
      <form className="executor-form" onSubmit={addRoot}>
        <input name="name" required pattern="[A-Za-z][A-Za-z0-9_]{1,31}" placeholder="名称，如 MODELS" aria-label="逻辑路径名称" />
        <input name="path" required className="wide" placeholder="这台电脑上的文件夹，如 I:\NAS\Models" aria-label="文件夹路径" />
        <button disabled={busy}>添加</button>
      </form>
    </section>
    <section className="card"><h2>权限与凭据</h2>
      <label className="preference" style={{ borderTop: 0 }}><span>每条命令都先问我<small>{status.confirm_run
        ? '每次执行命令或启动任务前，这台电脑都会弹出确认。'
        : '命令直接执行并写入审计日志。删除文件夹、永久删除和白名单以外的程序仍会先问你。'}</small></span>
        <input type="checkbox" role="switch" checked={status.confirm_run} disabled={busy} onChange={e => { const on = e.currentTarget.checked; void act(() => api.setConfirmRun(on)); }} /></label>
      <div className="preference"><span>Hugging Face 令牌<small>{hasToken === null ? '正在检查…' : hasToken
        ? '已保存在 Windows 凭据管理器。只在下载时发给 huggingface.co，Claude 读不到。' : '未保存。下载需要登录的模型时才需要。'}</small></span>
        {hasToken ? <button disabled={busy} onClick={() => void act(async () => { await api.clearToken(); setHasToken(false); })}>删除令牌</button> : null}</div>
      <form className="executor-form" onSubmit={saveToken}>
        <input name="token" type="password" autoComplete="off" required className="wide" placeholder="粘贴新的令牌" aria-label="Hugging Face 令牌" />
        <button disabled={busy}>保存令牌</button>
      </form>
    </section>
    <section className="card"><h2>Claude 桌面应用</h2>
      {client ? <>
        <p className="executor-empty">{!client.client_found ? '没有找到 Claude 桌面应用的配置文件。安装并打开过一次后再注册。'
          : client.registered ? '已注册。如果 Claude 里还看不到工具，完全退出 Claude 再打开。'
          : client.stale ? '已注册，但指向旧的安装位置。重新注册即可。' : '尚未注册。注册只添加本执行器一项，其他 MCP 配置保持不变，并先备份原文件。'}</p>
        <p className="executor-empty">配置文件：{client.config_path}</p>
        <div className="executor-form">
          <button disabled={busy || client.registered || !client.client_found} onClick={() => void act(async () => setClient(await api.register()))}>{client.stale ? '重新注册' : '注册到 Claude 桌面应用'}</button>
          {client.registered || client.stale ? <button className="ghost" disabled={busy} onClick={() => void act(async () => setClient(await api.unregister()))}>取消注册</button> : null}
        </div></> : <p className="executor-empty">正在检查…</p>}
    </section>
  </section>;
}
