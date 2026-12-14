import type { ErrorCode, Result, WorkspaceView } from '../../../../../packages/contracts/src/index.js';

export const dateTime = (time?: string | null) => time ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : '尚未验证';
export const roleName = (w: WorkspaceView) => w.access_role === 'source' ? '只读来源' : w.environment === 'production' ? '正式工作区' : '测试工作区';
export const statusName: Record<WorkspaceView['status'], string> = {
  Connected: '已验证', Configured: '待验证', 'Auth required': '需重新授权', Degraded: '连接异常',
};
export const connectionLabel = (w: WorkspaceView) => w.label + ' · ' + roleName(w) + ' · ' + w.id.slice(0, 8);
const errors: Partial<Record<ErrorCode,string>> = {
  AUTH_REQUIRED: '连接已失效，请在工作区重新授权。',
  FORBIDDEN: '当前连接没有访问权限，请检查 Notion 共享范围。',
  NOT_FOUND_OR_NOT_SHARED: '找不到目标，或它尚未共享给当前连接。请检查工作区和页面链接。',
  WORKSPACE_MISMATCH: '返回的工作区与所选目标不符，请核对身份后重试。',
  TEST_WORKSPACE_ONLY: '请为这个操作选择测试工作区。',
  PROTECTED_WORKSPACE: '这个工作区受到保护，请核对环境和连接用途。',
  UNKNOWN_WORKSPACE: '工作区已不可用，请刷新工作区列表。',
  RATE_LIMITED: '请求过于频繁，请稍后再试。',
  NETWORK_ERROR: '无法连接 Notion，请检查网络。',
  VAULT_UNAVAILABLE: '无法访问 Windows 凭据管理器，请检查当前账户。',
  IDENTITY_UNAVAILABLE: '无法确认这个连接对应的工作区身份。',
  WORKSPACE_EXISTS: '这个工作区已连接。更换凭据请使用「重新授权」。',
  CONNECTION_BUSY: '已有连接操作在进行，请等它完成。',
  CREDENTIAL_STATE_UNCERTAIN: '凭据保存状态不确定，请先重新验证连接。',
  OAUTH_FAILED: '浏览器授权未完成，请检查授权应用和回调地址。',
  OAUTH_CALLBACK_BUSY: '授权回调端口正在使用，请完成或取消上一次授权。',
  INELIGIBLE_ROOT: '请选择一个可访问、未归档的普通页面作为项目根页面。',
  UNKNOWN_PROJECT: '未找到对应项目，请刷新项目路由。',
  AMBIGUOUS_TARGET: '存在多个同名项目，请使用唯一的项目标识。',
  ROUTE_CONFLICT: '项目路由已改变，请重新选择并核对根页面。',
  IDEMPOTENCY_CONFLICT: '此重试编号已用于不同内容，请核对原请求。',
  WRITE_DISABLED: '当前工作区未开启内容写入。',
  WRITE_ACCESS_DENIED: '当前目标超出写入范围，请核对工作区权限和项目根页面。',
  CONTENT_ACCESS_DENIED: '此连接不能读取该内容。',
  CONTENT_CONFLICT: '内容版本已变化，请重新读取并核对修改。',
  APPROVAL_REQUIRED: '需先确认这项变更。',
  APPROVAL_INVALID: '确认已过期或不匹配，请重新核对变更。',
  MUTATION_BUSY: '已有操作正在处理，请稍后检查结果。',
  MUTATION_OUTCOME_UNKNOWN: '写入结果未知，请用原编号核对，避免重复提交。',
  READBACK_FAILED: '暂时无法回读结果，请用原编号核对。',
  HANDSHAKE_FAILED: '未能确认连接，请检查客户端版本与启动路径。',
};
export function problem(response: Pick<Result<unknown>, 'code'|'errors'>) {
  return (errors[response.code] ?? (response.errors.join(' ') || '操作未完成。')) + ' (' + response.code + ')';
}
export function warning(message: string) {
  if (message.startsWith('Search is an index')) return '搜索仅包含已共享且已建立索引的页面。';
  if (/no shared (objects|pages)/i.test(message)) return '未发现已共享内容，请检查 Notion 的页面共享设置。';
  return message;
}
const events: Record<string,string> = {
  'Backend started':'管理服务已启动', 'Backend resumed':'管理服务已恢复', 'Workspace connected':'已连接工作区',
  'Workspace reauthorized':'已重新授权工作区', 'Workspace verified':'已验证工作区', 'Workspace verification failed':'工作区验证失败',
  'Accessible pages searched':'已搜索共享页面', 'Page inspected':'已检查页面', 'Project route saved':'已保存项目路由',
  'Project resolved':'已定位项目', 'Workspace writes disabled':'已关闭内容写入',
  'Test Workspace writes enabled':'已开启测试工作区写入', 'Production Workspace writes enabled':'已开启正式工作区写入',
  'Page access checked':'已核对页面访问权限', 'Page access check failed':'页面访问检查失败',
  'Workspace connection failed':'工作区连接失败', 'Workspace reauthorization failed':'工作区重新授权失败',
  'Workspace OAuth connection failed':'浏览器授权失败', 'OAuth token refresh failed':'OAuth 令牌刷新失败',
  'Project route save failed':'项目路由保存失败', 'Project route resolution failed':'项目路由验证失败',
  'Workspace searched':'已搜索工作区','Workspace search':'已搜索工作区','Page read':'已读取页面',
};
export function eventName(action:string) {
  return events[action] ?? action
    .replace(/^Project route (\S+) saved$/, '已保存项目路由 $1')
    .replace(/^Project route (\S+) resolved$/, '已验证项目路由 $1')
    .replace(/^Message board (\S+) posting enabled$/, '已启用 $1 留言板追加')
    .replace(/^Message board (\S+) posting paused$/, '已暂停 $1 留言板追加')
    .replace(/^Content (\S+) verified \((.*)\)$/, '已回读验证 $1（$2）');
}
