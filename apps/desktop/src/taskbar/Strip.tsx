import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { type BatteryDevice, isLow, kindIcon, stripDevices } from '../features/battery/rules.js';
import { useBattery } from '../features/battery/useBattery.js';

const native = '__TAURI_INTERNALS__' in window;

/** Taskbar battery strip: one compact cell per connected device. The host places and sizes the window. */
export function Strip() {
  const { devices } = useBattery();
  const shown = stripDevices(devices ?? []);
  const light = useTaskbarLight();
  const row = useRef<HTMLDivElement>(null);

  // Tell the host how wide the content is (the observer catches text changes); 0 (no devices) hides the window.
  const reported = useRef(-1);
  useLayoutEffect(() => {
    const element = row.current;
    if (!native || !element) return;
    const report = () => {
      const next = shown.length ? Math.ceil(element.getBoundingClientRect().width) : 0;
      if (next !== reported.current) { reported.current = next; void invoke('taskbar_fit', { width: next }); }
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [shown.length]);

  return (
    <div ref={row} className={`strip ${light ? 'light' : 'dark'}`} onClick={() => void invoke('pet_open', { panel: 'battery' })}>
      {shown.map(device => <Cell key={device.key} device={device} />)}
    </div>
  );
}

function Cell({ device }: { device: BatteryDevice }) {
  const low = isLow(device);
  return (
    <div className={`cell${low ? ' low' : ''}${device.charging ? ' charging' : ''}`} title={`${device.name} · ${device.percent}%${device.charging ? ' · 充电中' : ''} · ${device.via}`}>
      <span className="kind" aria-hidden="true">{kindIcon[device.kind]}</span>
      <span className="level">
        <span className="percent">{device.charging ? '⚡' : ''}{device.percent}%</span>
        <span className="gauge"><i style={{ width: `${device.percent}%` }} /></span>
      </span>
    </div>
  );
}

function useTaskbarLight() {
  const [light, setLight] = useState(false);
  useEffect(() => {
    if (!native) return;
    void invoke<boolean>('taskbar_theme').then(setLight);
    const off = listen<boolean>('taskbar://theme', event => setLight(event.payload));
    return () => { void off.then(stop => stop()); };
  }, []);
  return light;
}
