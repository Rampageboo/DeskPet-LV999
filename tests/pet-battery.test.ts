import { describe, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const { isLow, levelText, newlyLow, weakest } = await import('../apps/desktop/src/pet/battery.js');
import type { BatteryDevice } from '../apps/desktop/src/pet/battery.js';

const device = (over: Partial<BatteryDevice>): BatteryDevice => ({
  key: 'k', name: 'Mouse', via: 'Bluetooth', kind: 'mouse', percent: 50, level: '', detail: '',
  charging: false, full: false, asleep: false, connected: true, ...over,
});

describe('pet battery rules', () => {
  it('treats only connected, discharging, known levels at or below 15% as low', () => {
    expect(isLow(device({ percent: 15 }))).toBe(true);
    expect(isLow(device({ percent: 16 }))).toBe(false);
    expect(isLow(device({ percent: 5, charging: true }))).toBe(false);
    expect(isLow(device({ percent: 5, connected: false }))).toBe(false);
    expect(isLow(device({ percent: -1 }))).toBe(false);
  });

  it('announces a low device once until it charges or climbs above 20%', () => {
    const warned = new Set<string>();
    expect(newlyLow([device({ percent: 10 })], warned)).toHaveLength(1);
    expect(newlyLow([device({ percent: 9 })], warned)).toHaveLength(0);
    expect(newlyLow([device({ percent: 18 })], warned)).toHaveLength(0);
    expect(newlyLow([device({ percent: 12 })], warned)).toHaveLength(0);
    newlyLow([device({ percent: 12, charging: true })], warned);
    expect(newlyLow([device({ percent: 12 })], warned)).toHaveLength(1);
  });

  it('picks the weakest connected device with a known level', () => {
    const list = [device({ key: 'a', percent: 70 }), device({ key: 'b', percent: 20 }),
      device({ key: 'c', percent: 5, connected: false }), device({ key: 'd', percent: -1 })];
    expect(weakest(list)?.key).toBe('b');
    expect(weakest([])).toBeUndefined();
  });

  it('falls back to the coarse level text when the percent is unknown', () => {
    expect(levelText(device({ percent: 42 }))).toBe('42%');
    expect(levelText(device({ percent: -1, level: 'Low' }))).toBe('Low');
    expect(levelText(device({ percent: -1 }))).toBe('未知');
  });
});
