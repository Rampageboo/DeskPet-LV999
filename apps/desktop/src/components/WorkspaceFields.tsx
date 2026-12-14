import { useState } from 'react';
import type { WorkspaceEnvironmentId, WorkspaceView } from '../../../../packages/contracts/src/index.js';

export function useWorkspaceTarget(workspace?: WorkspaceView) {
  const [environment, setEnvironment] = useState<WorkspaceEnvironmentId>(workspace?.environment ?? 'production');
  const [role, setRole] = useState<'source'|'target'>(workspace?.access_role ?? 'target');
  const source = role === 'source';
  const production = environment === 'production';
  const fields = <>
    <div className="n-pair">
      <label className="form-field">连接用途
        <select value={role} disabled={!!workspace} onChange={e => {
          setRole(e.target.value as 'target'|'source');
          if (e.target.value === 'source') setEnvironment('production');
        }}>
          <option value="target">目标工作区</option><option value="source">Vibecode · 只读来源</option>
        </select>
      </label>
      <label className="form-field">连接环境
        <select value={environment} disabled={!!workspace || source} onChange={e => setEnvironment(e.target.value as WorkspaceEnvironmentId)}>
          <option value="production">正式</option><option value="test">测试</option>
        </select>
      </label>
    </div>
    {production && <label className="form-field">Notion 工作区名称
      <input key={role} name="expected_workspace_name" required maxLength={200}
        defaultValue={workspace?.verified_name ?? (source ? 'Vibecode' : '')} placeholder="填写 Notion 中显示的完整名称"/>
    </label>}
    {workspace && <div className="connection-target"><strong>{workspace.label}</strong>
      <span className="mono">{workspace.id}</span>新授权必须属于同一个工作区。</div>}
    {source && <p className="notice">此来源只允许读取，不能设为项目目标或开启内容写入。</p>}
  </>;
  const consent = source ? '我确认将 Vibecode 作为只读迁移来源。' : production
    ? workspace ? '我确认更新这个正式工作区的授权。' : '我确认连接这个正式工作区。默认只读，写入需要单独开启。'
    : '我确认这是测试工作区，且不属于 Vibecode 或 Honour。';
  return { environment, role, fields, consent };
}
