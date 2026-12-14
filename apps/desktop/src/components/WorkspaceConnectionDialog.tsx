import { useEffect, useRef, type FormEvent } from 'react';
import type { WorkspaceView, WorkspaceEnvironmentId } from '../../../../packages/contracts/src/index.js';
import { useWorkspaceTarget } from './WorkspaceFields.js';

type Props = {
  workspace?: WorkspaceView;
  busy: boolean;
  failure: string | null;
  onClose: () => void;
  onSubmit: (label: string, token: string, environment: WorkspaceEnvironmentId, expectedName?: string, role?: 'source'|'target') => Promise<void>;
};

export function WorkspaceConnectionDialog({ workspace, busy, failure, onClose, onSubmit }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { fields, role, environment, consent } = useWorkspaceTarget(workspace);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector<HTMLInputElement>('input:not([disabled])')?.focus();
    return () => node.close();
  }, []);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const controls = event.currentTarget.elements;
    const input = (name:string) => controls.namedItem(name) as HTMLInputElement | null;
    const field = input('connection_token')!;
    const token = field.value.trim();
    field.value = '';
    void onSubmit(input('display_name')?.value.trim() ?? '', token, environment,
      input('expected_workspace_name')?.value.trim() || undefined, role);
  }
  return <dialog ref={dialog} className="connection-dialog n-modal" aria-labelledby="connection-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit} autoComplete="off">
      <h2 id="connection-title">{workspace ? '重新授权工作区' : '使用令牌连接'}</h2>
      <p>先在 Notion 把需要的页面共享给内部集成，再验证工作区身份和读取权限。</p>
      <fieldset className="n-fields" disabled={busy}>
        {fields}
        {!workspace && <label className="form-field">本地显示名称（可选）
          <input name="display_name" type="text" maxLength={80} placeholder="默认使用工作区名称"/>
        </label>}
        <label className="form-field">内部集成令牌
          <input name="connection_token" type="password" required maxLength={2048} autoComplete="off"
            spellCheck={false} autoCapitalize="none" data-lpignore="true" data-1p-ignore="true"/>
          <span className="field-hint">验证成功后保存到 Windows 凭据管理器。提交时清空输入框，失败后需重新输入。</span>
        </label>
        <label key={consent} className="test-confirm"><input name="test_confirm" type="checkbox" required/><span>{consent}</span></label>
      </fieldset>
      {failure && <div role="alert" className="form-error">{failure}</div>}
      {busy && <p role="status">正在验证身份和读取权限…</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="primary" type="submit" disabled={busy}>{busy ? '验证中…' : workspace ? '验证并更换令牌' : '验证并连接'}</button></div>
    </form>
  </dialog>;
}
