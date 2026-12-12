import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { type BatteryDevice, deviceState, isLow, kindIcon, knownPercent, levelText, stripDevices } from '../features/battery/rules.js';
import { useBattery } from '../features/battery/useBattery.js';

const native = '__TAURI_INTERNALS__' in window;

/** Taskbar battery strip: one compact cell per connected device. The host places and sizes the window. */
export function Strip() {
  const { devices, error } = useBattery();
  const shown = stripDevices(devices ?? []).sort((a, b) => Number(isLow(b)) - Number(isLow(a)) || a.key.localeCompare(b.key));
  const light = useTaskbarLight();
  const row = useRef<HTMLDivElement>(null);

  // Tell the host how wide the content is (the observer catches text changes); 0 (no devices) hides the window.
  const reported = useRef(-1);
  useLayoutEffect(() => {
    const element = row.current;
    if (!native || !element) return;
    const report = () => {
      const next = shown.length ? Math.ceil(element.getBoundingClientRect().width) : 0;
      if (next !== reported.current) {
        reported.current = next;
        void invoke('taskbar_fit', { width: next }).catch(() => { if (reported.current === next) reported.current = -1; });
      }
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [shown.length]);

  return (
    <div ref={row} className={`strip ${light ? 'light' : 'dark'}`}>
      {shown.map(device => <Cell key={device.key} device={device} stale={!!error} />)}
    </div>
  );
}

function Cell({ device, stale }: { device: BatteryDevice; stale: boolean }) {
  const low = isLow(device);
  return (
    <button type="button" className={`cell${low ? ' low' : ''}${device.charging ? ' charging' : ''}${device.asleep || stale ? ' stale' : ''}`}
      title={`${device.name} · ${levelText(device)} · ${deviceState(device)} · ${device.via}${stale ? ' · 读取失败，显示上次读数' : ''} · 点击查看设备电量`}
      aria-label={`${device.name}，${levelText(device)}，${deviceState(device)}${stale ? '，读取失败' : ''}，打开设备电量`}
      onClick={() => { if (native) void invoke('pet_open', { panel: 'battery' }).catch(() => undefined); }}>
      <span className="kind" aria-hidden="true">{kindIcon[device.kind]}</span>
      <span className="level">
        <span className="percent">{device.charging && !device.asleep ? '⚡' : ''}{levelText(device)}</span>
        {knownPercent(device) ? <span className="gauge"><i style={{ width: `${device.percent}%` }} /></span> : <span className="coarse">等级</span>}
      </span>
    </button>
  );
}

function useTaskbarLight() {
  const [light, setLight] = useState(false);
  useEffect(() => {
    if (!native) return;
    let alive = true;
    let updated = false;
    const off = listen<boolean>('taskbar://theme', event => { if (alive) { updated = true; setLight(event.payload); } });
    void off.then(() => invoke<boolean>('taskbar_theme')).then(value => { if (alive && !updated) setLight(value); }).catch(() => undefined);
    return () => { alive = false; void off.then(stop => stop()).catch(() => undefined); };
  }, []);
  return light;
}
