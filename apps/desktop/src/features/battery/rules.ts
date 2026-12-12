// Pure battery rules shared by the pet and the console.
/** One device as read by the host (packages/battery). */
export interface BatteryDevice {
  key: string; name: string; via: string;
  kind: 'mouse' | 'headset' | 'keyboard' | 'gamepad' | 'phone' | 'other';
  /** 0..100, or -1 when unknown right now. */
  percent: number;
  level: string; detail: string;
  charging: boolean; full: boolean; asleep: boolean; connected: boolean;
}

export const LOW_PERCENT = 15;
/** A device must climb above this (or charge) before it can warn again. */
const REARM_PERCENT = 20;

export const kindIcon: Record<BatteryDevice['kind'], string> = {
  mouse: '🖱', headset: '🎧', keyboard: '⌨', gamepad: '🎮', phone: '📱', other: '🔋',
};

/** Invalid percentages must never become a negative/overflowing meter. */
export const knownPercent = (d: BatteryDevice) => Number.isFinite(d.percent) && d.percent >= 0 && d.percent <= 100;
const coarseLevel = (d: BatteryDevice) => d.level.trim().toLowerCase();
const levelNames: Record<string, string> = { full: '满电', good: '充足', low: '偏低', critical: '极低' };
export const levelText = (d: BatteryDevice) =>
  knownPercent(d) ? `${Math.round(d.percent)}%` : Object.hasOwn(levelNames, coarseLevel(d)) ? levelNames[coarseLevel(d)] : d.level || '未知';

/** Devices without a percentage still report a coarse level ("full", "good", "low", "critical"). */
const coarseLow = (d: BatteryDevice) => ['low', 'critical'].includes(coarseLevel(d));

export const isLow = (d: BatteryDevice) =>
  d.connected && !d.asleep && !d.charging && !d.full && (knownPercent(d) ? d.percent <= LOW_PERCENT : coarseLow(d));

const recovered = (d: BatteryDevice) =>
  d.connected && !d.asleep && (d.charging || d.full || (knownPercent(d) ? d.percent > REARM_PERCENT : ['good', 'full'].includes(coarseLevel(d))));

/** Devices that just became low. `warned` keeps keys already announced until they recover. */
export function newlyLow(devices: BatteryDevice[], warned: Set<string>): BatteryDevice[] {
  const fresh: BatteryDevice[] = [];
  for (const d of devices) {
    if (isLow(d)) { if (!warned.has(d.key)) { warned.add(d.key); fresh.push(d); } }
    else if (recovered(d)) warned.delete(d.key);
  }
  return fresh;
}

/** The connected device with the lowest known level, for the badge on the pet. */
export function weakest(devices: BatteryDevice[]): BatteryDevice | undefined {
  return stripDevices(devices).filter(d => !d.asleep)
    .sort((a, b) => Number(isLow(b)) - Number(isLow(a)) || Number(a.charging || a.full) - Number(b.charging || b.full) || levelRank(a) - levelRank(b) || a.key.localeCompare(b.key))[0];
}

/** Devices worth a place on the taskbar: connected, with a known level. */
export const stripDevices = (devices: BatteryDevice[]) => devices.filter(d => d.connected && (knownPercent(d) || Object.hasOwn(levelNames, coarseLevel(d))));

// Coarse ranks order devices only; they are never displayed as invented percentages.
const coarseRanks: Record<string, number> = { critical: 0, low: 15, good: 70, full: 100 };
const levelRank = (d: BatteryDevice) => knownPercent(d) ? d.percent : Object.hasOwn(coarseRanks, coarseLevel(d)) ? coarseRanks[coarseLevel(d)] : 101;

export const deviceState = (d: BatteryDevice) => !d.connected ? '未连接' : d.asleep ? '暂未响应 · 上次读数' : d.full ? '已充满' : d.charging ? '充电中' : isLow(d) ? '电量低' : knownPercent(d) || Object.hasOwn(levelNames, coarseLevel(d)) ? '使用中' : '电量未知';

export type BatteryFilter = 'all' | 'connected' | 'low' | 'charging';
export function filterDevices(devices: BatteryDevice[], filter: BatteryFilter, search: string): BatteryDevice[] {
  const query = search.trim().toLocaleLowerCase();
  return devices.filter(d => (filter === 'all' || filter === 'connected' && d.connected || filter === 'low' && isLow(d) || filter === 'charging' && d.connected && !d.asleep && (d.charging || d.full))
    && (!query || `${d.name} ${d.via} ${d.detail}`.toLocaleLowerCase().includes(query)))
    .sort((a, b) => Number(b.connected) - Number(a.connected) || Number(isLow(b)) - Number(isLow(a)) || Number(a.asleep) - Number(b.asleep) || a.name.localeCompare(b.name, 'zh-CN') || a.key.localeCompare(b.key));
}
