import { describe, expect, it } from 'vitest';
import { deviceState, filterDevices, isLow, knownPercent, levelText, newlyLow, stripDevices, weakest, type BatteryDevice } from '../apps/desktop/src/features/battery/rules.js';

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
    expect(isLow(device({ percent: -1, level: 'low' }))).toBe(true);
    expect(isLow(device({ percent: -1, level: 'critical', charging: true }))).toBe(false);
    expect(isLow(device({ percent: -1, level: 'good' }))).toBe(false);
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

  it('warns once for a coarse low level until it reports good or full again', () => {
    const warned = new Set<string>();
    expect(newlyLow([device({ percent: -1, level: 'low' })], warned)).toHaveLength(1);
    expect(newlyLow([device({ percent: -1, level: 'critical' })], warned)).toHaveLength(0);
    newlyLow([device({ percent: -1, level: 'good' })], warned);
    expect(newlyLow([device({ percent: -1, level: 'low' })], warned)).toHaveLength(1);
  });

  it('picks the weakest connected device with a known level', () => {
    const list = [device({ key: 'a', percent: 70 }), device({ key: 'b', percent: 20 }),
      device({ key: 'c', percent: 5, connected: false }), device({ key: 'd', percent: -1 })];
    expect(weakest(list)?.key).toBe('b');
    expect(weakest([])).toBeUndefined();
  });

  it('falls back to the coarse level text when the percent is unknown', () => {
    expect(levelText(device({ percent: 42 }))).toBe('42%');
    expect(levelText(device({ percent: -1, level: 'Low' }))).toBe('偏低');
    expect(levelText(device({ percent: -1 }))).toBe('未知');
  });

  it('puts only connected devices with a known level on the taskbar', () => {
    const list = [device({ key: 'a' }), device({ key: 'b', connected: false }), device({ key: 'c', percent: -1 }), device({ key: 'd', percent: -1, level: 'critical' })];
    expect(stripDevices(list).map(d => d.key)).toEqual(['a', 'd']);
    expect(levelText(list[3])).toBe('极低');
  });

  it('does not warn or rearm from cached sleeping, disconnected or full readings', () => {
    expect(isLow(device({ percent: 2, asleep: true }))).toBe(false);
    expect(isLow(device({ percent: 2, full: true }))).toBe(false);
    const warned = new Set(['k']);
    newlyLow([device({ percent: 100, connected: false })], warned);
    newlyLow([device({ percent: 100, asleep: true })], warned);
    expect(newlyLow([device({ percent: 5 })], warned)).toEqual([]);
    expect(deviceState(device({ charging: true, full: true }))).toBe('已充满');
    expect(deviceState(device({ charging: true, asleep: true }))).toContain('上次读数');
  });

  it('includes coarse low devices in the pet badge without fabricating a percent', () => {
    const coarse = device({ key: 'coarse', percent: -1, level: ' Critical ' });
    expect(weakest([device({ percent: 30 }), coarse])?.key).toBe('coarse');
    expect(isLow(coarse)).toBe(true);
    expect(knownPercent(coarse)).toBe(false);
    expect(levelText(coarse)).toBe('极低');
    expect(weakest([device({ percent: 2, asleep: true })])).toBeUndefined();
  });

  it('rejects invalid percent values and unrecognized coarse levels', () => {
    for (const percent of [NaN, Infinity, -1, 101]) {
      const invalid = device({ percent });
      expect(knownPercent(invalid)).toBe(false);
      expect(levelText(invalid)).toBe('未知');
      expect(stripDevices([invalid])).toEqual([]);
    }
    expect(stripDevices([device({ percent: -1, level: 'constructor' })])).toEqual([]);
    expect(knownPercent(device({ percent: 0 }))).toBe(true);
  });

  it('filters by attention, connection and search while keeping priority order stable', () => {
    const list = [device({ key: 'off', name: 'A', connected: false }), device({ key: 'normal', name: 'B' }),
      device({ key: 'low', name: 'Logitech keyboard', percent: 10 }), device({ key: 'charge', name: 'C', charging: true })];
    expect(filterDevices(list, 'all', '').map(d => d.key)).toEqual(['low', 'normal', 'charge', 'off']);
    expect(filterDevices(list, 'low', ' LOGITECH ').map(d => d.key)).toEqual(['low']);
    expect(filterDevices(list, 'charging', '').map(d => d.key)).toEqual(['charge']);
    expect(filterDevices(list, 'connected', 'Bluetooth')).toHaveLength(3);
    expect(filterDevices(list, 'all', 'missing')).toEqual([]);
  });
});
