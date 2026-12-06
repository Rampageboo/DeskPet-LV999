// Display helpers for the shelf; pure so they can be unit tested.
export function formatBytes(bytes: number): string {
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
