import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { listen } from '@tauri-apps/api/event';
import { isLow, kindIcon, levelText, newlyLow, weakest } from '../features/battery/rules.js';
import { refreshBattery, useBattery } from '../features/battery/useBattery.js';
import { publish } from '../features/shelf/api.js';
import { useShelf } from '../features/shelf/useShelf.js';
import { currentState, type Look, type PetState } from './look.js';
import { Sprite } from './Sprite.js';

type Mood = 'idle' | 'happy' | 'sleepy' | 'worried';
type Panel = null | 'menu' | 'battery';

const native = '__TAURI_INTERNALS__' in window;
const SLEEP_AFTER = 5 * 60_000;
const DRAG_THRESHOLD = 4;
/** A drag counts as finished once the window stops moving for this long. */
const DRAG_SETTLE = 250;
const greetings = ['在呢～', '今天也要加油', '摸摸头？', '有事叫我', '嘿嘿'];

export function Pet() {
  const [mood, setMood] = useState<Mood>('idle');
  const [panel, setPanel] = useState<Panel>(null);
  const [bubble, setBubble] = useState<string | null>('点我打开菜单');
  const [dropping, setDropping] = useState(false);
  const [blink, setBlink] = useState(false);
  const warned = useRef(new Set<string>());
  const lastTouch = useRef(Date.now());
  const bubbleTimer = useRef<number | undefined>(undefined);
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  // Character pack (null: built-in placeholder) and what it is doing on top of the mood.
  const [look, setLook] = useState<Look | null>(null);
  const [oneShot, setOneShot] = useState<PetState | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragTimer = useRef<number | undefined>(undefined);
  const play = useCallback((state: PetState) => setOneShot(state), []);

  const say = useCallback((text: string, ms = 4000) => {
    setBubble(text);
    window.clearTimeout(bubbleTimer.current);
    bubbleTimer.current = window.setTimeout(() => setBubble(null), ms);
  }, []);

  const touch = useCallback(() => {
    lastTouch.current = Date.now();
    setMood(m => (m === 'sleepy' ? 'idle' : m));
  }, []);

  // The look comes from the host and changes from the tray menu.
  useEffect(() => {
    if (!native) return;
    void invoke<Look | null>('pet_look').then(setLook).catch(() => setLook(null));
    const offLook = listen<Look | null>('pet://look', ({ payload }) => { setOneShot(null); setLook(payload); });
    const offSay = listen<string>('pet://say', ({ payload }) => { setMood('worried'); say(payload, 8000); });
    return () => { void offLook.then(stop => stop()); void offSay.then(stop => stop()); };
  }, [say]);

  // A drag ends when the window stops moving; the pet then lands.
  const endDragSoon = useCallback((ms: number) => {
    window.clearTimeout(dragTimer.current);
    dragTimer.current = window.setTimeout(() => { setDragging(false); setOneShot('land'); }, ms);
  }, []);
  useEffect(() => {
    if (!native || !dragging) return;
    const off = getCurrentWindow().onMoved(() => endDragSoon(DRAG_SETTLE));
    return () => { void off.then(stop => stop()); };
  }, [dragging, endDragSoon]);

  // Now and then, an idle pet fidgets.
  useEffect(() => {
    if (!look || mood !== 'idle' || oneShot || dragging) return;
    const id = window.setTimeout(() => setOneShot('fidget'), 20_000 + Math.random() * 25_000);
    return () => window.clearTimeout(id);
  }, [look, mood, oneShot, dragging]);

  // Battery readings are pushed by the host. A low device makes the pet worried and announces it once per low episode.
  const battery = useBattery();
  const devices = battery.devices ?? null;
  useEffect(() => {
    if (!battery.devices) return;
    const fresh = newlyLow(battery.devices, warned.current);
    if (fresh.length) {
      setMood('worried');
      say(fresh.map(d => `${d.name} 只剩 ${levelText(d)} 了，记得充电！`).join('\n'), 12_000);
    } else if (!battery.devices.some(isLow)) setMood(m => (m === 'worried' ? 'idle' : m));
  }, [battery.devices, say]);

  // LocalShelf: background results become speech bubbles; files dropped on the pet go onto the shelf.
  const shelf = useShelf(useCallback((message: string, error: boolean) => {
    if (error) setMood('worried');
    say(message, 6000);
  }, [say]));
  const shelfReady = shelf.status.state === 'ready';
  useEffect(() => {
    if (!native) return;
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter' || payload.type === 'over') { setDropping(true); return; }
      setDropping(false);
      if (payload.type !== 'drop' || !payload.paths.length) return;
      touch();
      if (!shelfReady) { say('文件架还没准备好'); return; }
      setMood('happy');
      play('happy');
      say(`放上文件架：${payload.paths.length} 项`);
      void publish(payload.paths).catch(e => { setMood('worried'); say(String(e), 6000); });
    });
    return () => { void off.then(stop => stop()); };
  }, [shelfReady, say, touch, play]);

  // The taskbar strip opens the battery panel through the host.
  useEffect(() => {
    if (!native) return;
    const off = listen<string>('pet://open', ({ payload }) => {
      if (payload !== 'battery') return;
      touch();
      setPanel('battery');
      void refreshBattery();
    });
    return () => { void off.then(stop => stop()); };
  }, [touch]);

  // Blink and fall asleep when left alone.
  useEffect(() => {
    const blinkId = window.setInterval(() => { setBlink(true); window.setTimeout(() => setBlink(false), 140); }, 3800);
    const sleepId = window.setInterval(() => {
      if (Date.now() - lastTouch.current > SLEEP_AFTER) setMood(m => (m === 'idle' ? 'sleepy' : m));
    }, 15_000);
    const hideFirstHint = window.setTimeout(() => setBubble(b => (b === '点我打开菜单' ? null : b)), 6000);
    return () => { window.clearInterval(blinkId); window.clearInterval(sleepId); window.clearTimeout(hideFirstHint); };
  }, []);

  // Close panels when the pet loses focus or on Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPanel(null); };
    const onBlur = () => setPanel(null);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('blur', onBlur); };
  }, []);

  // The window grows upward only while a panel is open, so it covers less of the desktop.
  const expanded = panel !== null;
  useEffect(() => { if (native) void invoke('pet_expand', { expanded }).catch(() => {}); }, [expanded]);

  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return;
    press.current = { x: e.screenX, y: e.screenY, dragging: false };
  }
  function onPointerMove(e: React.PointerEvent) {
    const p = press.current;
    if (!p || p.dragging || !native) return;
    if (Math.abs(e.screenX - p.x) + Math.abs(e.screenY - p.y) > DRAG_THRESHOLD) {
      p.dragging = true;
      setPanel(null);
      setDragging(true);
      // If the window never moves (a press without travel), still end the drag.
      endDragSoon(600);
      void getCurrentWindow().startDragging();
    }
  }
  function onPointerUp() {
    const p = press.current;
    press.current = null;
    if (!p || p.dragging) return;
    touch();
    play('poke');
    setPanel(v => (v ? null : 'menu'));
  }
  function onDoubleClick() {
    touch();
    setMood('happy');
    play('happy');
    say(greetings[Math.floor(Math.random() * greetings.length)]);
    window.setTimeout(() => setMood(m => (m === 'happy' ? 'idle' : m)), 1600);
  }

  async function run(action: 'battery' | 'console' | 'shelf' | 'hide' | 'quit') {
    touch();
    if (action === 'battery') { setPanel('battery'); void refreshBattery(); return; }
    setPanel(null);
    if (!native) return;
    if (action === 'console') await invoke('show_console');
    else if (action === 'shelf') await invoke('show_console', { page: 'Shelf' });
    else if (action === 'hide') { say('托盘里点我就回来'); window.setTimeout(() => void getCurrentWindow().hide(), 900); }
    else await invoke('quit_app');
  }

  const low = weakest(devices ?? []);

  return (
    <div className="pet-stage">
      <div className="pet-top">
        {panel === 'menu' ? (
          <div className="pet-panel" role="menu">
            <button role="menuitem" onClick={() => void run('battery')}>🔋 设备电量</button>
            <button role="menuitem" onClick={() => void run('console')}>📒 Notion 控制台</button>
            <button role="menuitem" onClick={() => void run('shelf')}>📦 文件架{shelf.state?.devices.some(d => d.online && d.files.length) ? ' ·新' : ''}</button>
            <hr />
            <button role="menuitem" onClick={() => void run('hide')}>👋 先藏起来</button>
            <button role="menuitem" onClick={() => void run('quit')}>退出</button>
          </div>
        ) : panel === 'battery' ? (
          <div className="pet-panel battery-panel">
            <div className="panel-head"><strong>设备电量</strong><button aria-label="返回" onClick={() => setPanel('menu')}>‹</button></div>
            {battery.error ? <p className="panel-note">{battery.error}</p>
              : !devices ? <p className="panel-note">读取中…</p>
              : devices.length === 0 ? <p className="panel-note">没有发现无线设备</p>
              : <ul>{devices.map(d => (
                  <li key={d.key} className={isLow(d) ? 'low' : !d.connected ? 'off' : ''}>
                    <span className="dev-icon">{kindIcon[d.kind]}</span>
                    <span className="dev-name" title={`${d.name} · ${d.via}`}>{d.name}</span>
                    <span className="dev-level">{d.charging ? '⚡' : ''}{d.connected ? levelText(d) : '未连接'}</span>
                    {d.percent >= 0 ? <i style={{ width: `${d.percent}%` }} /> : null}
                  </li>))}</ul>}
          </div>
        ) : bubble ? <div className="pet-bubble" role="status">{bubble}</div> : null}
      </div>
      <div className={`pet-body-wrap${dropping ? ' dropping' : ''}`} style={look ? { width: look.width, height: look.height } : undefined}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick} onContextMenu={e => { e.preventDefault(); touch(); setPanel('menu'); }}>
        {low ? <div className={`pet-badge ${isLow(low) ? 'low' : ''}`}>{kindIcon[low.kind]} {low.charging ? '⚡' : ''}{low.percent}%</div> : null}
        {look
          ? <Sprite look={look} state={currentState(mood, oneShot, dragging)} onDone={() => setOneShot(null)} />
          : <Creature mood={mood} blink={blink} />}
      </div>
    </div>
  );
}

/** Placeholder creature until the character art is ready. */
function Creature({ mood, blink }: { mood: Mood; blink: boolean }) {
  const closed = blink || mood === 'sleepy';
  const eye = (cx: number) => mood === 'happy'
    ? <path d={`M${cx - 6} 92 q6 -7 12 0`} className="eye-line" />
    : closed ? <path d={`M${cx - 6} 90 h12`} className="eye-line" />
    : <g><ellipse cx={cx} cy={89} rx={5} ry={6.5} className="eye" /><circle cx={cx + 1.8} cy={86.5} r={1.8} fill="#fff" /></g>;
  return (
    <svg className={`creature mood-${mood}`} viewBox="0 0 160 150" aria-label="桌宠">
      <ellipse cx="80" cy="143" rx="42" ry="5" className="shadow" />
      <g className="bob">
        <path d="M118 118 q30 -6 24 -34 q-4 14 -22 18" className="tail" />
        <path d="M44 62 L40 20 L70 46 Z" className="ear" /><path d="M116 62 L120 20 L90 46 Z" className="ear" />
        <path d="M48 52 L46 32 L62 46 Z" className="ear-in" /><path d="M112 52 L114 32 L98 46 Z" className="ear-in" />
        <ellipse cx="80" cy="96" rx="50" ry="46" className="body" />
        <path d="M34 90 q46 -40 92 0 q-8 -36 -46 -40 q-38 4 -46 40 Z" className="hood" />
        {eye(64)}{eye(96)}
        <ellipse cx="56" cy="103" rx="7" ry="4" className="blush" /><ellipse cx="104" cy="103" rx="7" ry="4" className="blush" />
        {mood === 'worried' ? <path d="M74 112 q6 -5 12 0" className="mouth" />
          : mood === 'sleepy' ? <ellipse cx="80" cy="110" rx="3" ry="2.4" className="mouth-fill" />
          : <path d="M74 108 q6 6 12 0" className="mouth" />}
      </g>
      {mood === 'sleepy' ? <text x="122" y="40" className="zzz">z<tspan dx="2" dy="-8">z</tspan></text> : null}
      {mood === 'worried' ? <text x="122" y="56" className="sweat">💦</text> : null}
    </svg>
  );
}
