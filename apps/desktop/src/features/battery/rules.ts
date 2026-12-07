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

export const levelText = (d: BatteryDevice) =>
  d.percent >= 0 ? `${d.percent}%` : d.level || '未知';

/** Devices without a percentage still report a coarse level ("full", "good", "low", "critical"). */
const coarseLow = (d: BatteryDevice) => d.level === 'low' || d.level === 'critical';

export const isLow = (d: BatteryDevice) =>
  d.connected && !d.charging && (d.percent >= 0 ? d.percent <= LOW_PERCENT : coarseLow(d));

const recovered = (d: BatteryDevice) =>
  d.charging || (d.percent >= 0 ? d.percent > REARM_PERCENT : d.level === 'good' || d.level === 'full');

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
  return devices.filter(d => d.connected && d.percent >= 0)
    .sort((a, b) => a.percent - b.percent)[0];
}

/** Devices worth a place on the taskbar: connected, with a known level. */
export const stripDevices = (devices: BatteryDevice[]) => devices.filter(d => d.connected && d.percent >= 0);
