import type { Retention, ShelfItem } from './api.js';

// Display helpers for the shelf; pure so they can be unit tested.
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

/** "还剩 12 分钟" style countdown; "已过期" once past. */
export function timeLeft(expiresAt: string, now = Date.now()): string {
  const ms = Date.parse(expiresAt) - now;
  if (!(ms > 0)) return '已过期';
  const minutes = Math.ceil(ms / 60000);
  if (minutes < 60) return `还剩 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `还剩 ${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ''}`;
}

/** Security ID shown on both computers during pairing: the certificate fingerprint in groups of four. */
export const groupFingerprint = (fingerprint: string) =>
  fingerprint.replace(/[^0-9a-f]/gi, '').toUpperCase().slice(0, 32).match(/.{1,4}/g)?.join(' ') ?? '';

export const formatPairCode = (code: string) => code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;

const statusText: Record<string, string> = {
  'Ready to pair': '可配对', Paired: '已配对', Online: '在线', Offline: '离线', 'Connection failed': '连接失败',
  Downloading: '下载中', 'Downloading folder': '下载文件夹中', Verified: '已完成并校验', 'Already present': '已存在相同文件',
  'Protected overwrite': '已覆盖（旧版本保留 7 天）', Failed: '失败',
};
export const translateStatus = (status: string) => statusText[status] ?? status;

export const isDownloading = (status: string) => status.startsWith('Downloading');
export const transferProgress = (value: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
export const validRetention = (value: string | null): Retention => value === '5m' || value === '1d' ? value : '15m';

export function filterShelfItems(items: ShelfItem[], query: string, kind: string, sort: string): ShelfItem[] {
  const needle = query.trim().toLocaleLowerCase();
  return items.filter(item => (kind === 'all' || item.kind === kind) && item.name.toLocaleLowerCase().includes(needle))
    .sort((a, b) => sort === 'size' ? b.size - a.size : sort === 'name' ? a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      : Date.parse(b.sharedAt) - Date.parse(a.sharedAt));
}

/** Keep useful engine details without leaking object serialization into an error toast. */
export function shelfError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error
    : error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : '';
  const message = raw.replace(/^Error:\s*/i, '').trim();
  const known: Record<string, string> = {
    'That computer is no longer visible. Refresh and try again.': '这台电脑已不可见，请刷新后重试。',
    "That item is no longer on the other computer's shelf.": '对方已取消共享这个文件，请刷新文件架。',
    "That clipboard item is no longer on the other computer's shelf.": '这条剪贴板内容已过期，请刷新后重试。',
    'Enter the six-digit code shown on the other computer.': '请输入对方电脑显示的六位配对码。',
    'The selected computer is no longer ready to pair. Refresh and choose it again.': '对方当前无法配对，请刷新后重新选择。',
    'Pair this device before pulling files.': '请先与这台电脑配对。',
    'Pair this device before copying.': '请先与这台电脑配对。',
    'LocalShelf is not running.': 'LocalShelf 已停止，请重新启动桌面应用。',
  };
  return known[message] ?? (message || '操作未完成，请稍后重试。');
}
