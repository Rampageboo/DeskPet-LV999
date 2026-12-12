import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { listen } from '@tauri-apps/api/event';
import { isLow, kindIcon, knownPercent, levelText, newlyLow, weakest } from '../features/battery/rules.js';
import { refreshBattery, useBattery } from '../features/battery/useBattery.js';
import { publish } from '../features/shelf/api.js';
import { validRetention } from '../features/shelf/format.js';
import { useShelf } from '../features/shelf/useShelf.js';
import { chatEvent, currentState, DEFAULT_LINES, line, variants, type LineEvent, type Look, type PetState } from './look.js';
import { Sprite } from './Sprite.js';
import { Creature, type Mood } from './Creature.js';
import { defaults, usePet } from './usePet.js';
import { NavIcon } from '../components/NavIcon.js';

type Panel = null | 'menu' | 'battery';
const native = '__TAURI_INTERNALS__' in window;
const DRAG_THRESHOLD = 4;
function shelfRetention() {
  try { return validRetention(localStorage.getItem('shelf.retention')); }
  catch { return '15m' as const; }
}
const durations = { '5m': '5 分钟', '15m': '15 分钟', '1d': '1 天' };

export function Pet() {
  const { status, change, error } = usePet();
  const options = status?.options ?? defaults;
  const visible = status?.visible ?? true;
  const [panel, setPanel] = useState<Panel>(null);
  const [bubble, setBubble] = useState<string | null>(native ? null : DEFAULT_LINES.greet[0]);
  const [dropping, setDropping] = useState(false);
  const [sleeping, setSleeping] = useState(false);
  const [lastTouch, setLastTouch] = useState(Date.now);
  const [reaction, setReaction] = useState<'happy' | 'worried' | null>(null);
  const warned = useRef(new Set<string>());
  const bubbleTimer = useRef<number | undefined>(undefined);
  const reactionTimer = useRef<number | undefined>(undefined);
  const dragTimer = useRef<number | undefined>(undefined);
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const [look, setLook] = useState<Look | null>(null);
  const [oneShot, setOneShot] = useState<PetState | null>(null);
  const [dragging, setDragging] = useState(false);
  const lookRef = useRef<Look | null>(null);
  const lastLine = useRef<string | null>(null);
  const important = useRef(false);
  const chat = useRef(options.chat);
  chat.current = options.chat;
  const battery = useBattery();
  const devices = battery.devices;
  const worried = !!devices?.some(isLow);
  // Transient reactions never erase an ongoing low battery episode or become the new idle state.
  const mood: Mood = reaction ?? (worried ? 'worried' : sleeping ? 'sleepy' : 'idle');

  const say = useCallback((text: string, ms = 4000, priority = true) => {
    if (!priority && important.current) return;
    important.current = priority;
    setBubble(text);
    window.clearTimeout(bubbleTimer.current);
    bubbleTimer.current = window.setTimeout(() => { important.current = false; setBubble(null); }, ms);
  }, []);
  const speak = useCallback((event: LineEvent, ms = 4000) => {
    if (!chat.current) return;
    const text = line(lookRef.current, event, lastLine.current);
    if (text) { lastLine.current = text; say(text, ms, false); }
  }, [say]);
  const react = useCallback((face: 'happy' | 'worried') => {
    setReaction(face);
    setOneShot(face === 'happy' ? 'happy' : null);
    window.clearTimeout(reactionTimer.current);
    reactionTimer.current = window.setTimeout(() => setReaction(null), face === 'happy' ? 1600 : 5000);
  }, []);
  const touch = useCallback(() => {
    setLastTouch(Date.now());
    if (sleeping) { setSleeping(false); speak('wake', 3000); }
  }, [sleeping, speak]);
  useEffect(() => () => {
    window.clearTimeout(dragTimer.current);
    window.clearTimeout(bubbleTimer.current);
    window.clearTimeout(reactionTimer.current);
  }, []);
  useEffect(() => {
    if (!options.chat && !important.current) setBubble(null);
    if (!options.sleep) setSleeping(false);
  }, [options.chat, options.sleep]);
  useEffect(() => { if (error) say(error); }, [error, say]);

  useEffect(() => {
    if (!native) { say(DEFAULT_LINES.greet[0], 6000, false); return; }
    if (!status) return;
    let alive = true, updated = false;
    const apply = (pack: Look | null) => {
      if (!alive) return;
      setOneShot(null);
      setLook(pack);
      lookRef.current = pack;
      speak('greet', 5000);
    };
    const offLook = listen<Look | null>('pet://look', ({ payload }) => { updated = true; apply(payload); });
    void offLook.then(() => invoke<Look | null>('pet_look')).then(pack => { if (!updated) apply(pack); })
      .catch(() => { if (alive) say('无法读取角色包，暂时使用内置形象。'); });
    const offSay = listen<string>('pet://say', ({ payload }) => { react('worried'); say(payload, 8000); });
    return () => { alive = false; void offLook.then(stop => stop()); void offSay.then(stop => stop()); };
  }, [!!status, react, say, speak]);

  // A missing or looping insert must not strand the character in a temporary action.
  useEffect(() => {
    if (!oneShot) return;
    const timer = window.setTimeout(() => setOneShot(null), look ? 10_000 : 1600);
    return () => window.clearTimeout(timer);
  }, [oneShot, look]);
  const endDragSoon = useCallback((ms: number) => {
    window.clearTimeout(dragTimer.current);
    dragTimer.current = window.setTimeout(() => {
      press.current = null; setDragging(false); setOneShot('land'); speak('land', 2500);
    }, ms);
  }, [speak]);
  useEffect(() => {
    if (!native || !dragging) return;
    const off = getCurrentWindow().onMoved(() => endDragSoon(250));
    return () => { void off.then(stop => stop()); };
  }, [dragging, endDragSoon]);

  useEffect(() => {
    if (!visible || panel || dragging || mood !== 'idle' || !options.sleep) return;
    const timer = window.setTimeout(() => { setSleeping(true); speak('sleep', 3000); },
      Math.max(0, lastTouch + options.sleep * 60_000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [visible, panel, dragging, mood, options.sleep, lastTouch, speak]);
  useEffect(() => {
    if (!visible || !look || options.still || panel || mood !== 'idle' || oneShot || dragging) return;
    if (!variants(look, 'fidget').length) return;
    const id = window.setTimeout(() => setOneShot('fidget'), 8000 + Math.random() * 12000);
    return () => window.clearTimeout(id);
  }, [visible, options.still, panel, look, mood, oneShot, dragging]);
  useEffect(() => {
    if (!visible || !options.chat || mood !== 'idle' || panel || dragging || bubble) return;
    const id = window.setTimeout(() => speak(chatEvent(new Date().getHours()), 5000), (4 + Math.random() * 4) * 60_000);
    return () => window.clearTimeout(id);
  }, [visible, options.chat, mood, panel, dragging, bubble, speak]);

  useEffect(() => {
    if (!devices || !visible) return;
    const fresh = newlyLow(devices, warned.current);
    if (fresh.length) say(fresh.map(d => d.name + ' 电量低（' + levelText(d) + '），记得充电！').join('\n'), 12_000);
  }, [devices, visible, say]);

  const shelf = useShelf(useCallback((message: string, failed: boolean) => {
    if (failed) react('worried');
    say(message, 6000);
  }, [say, react]));
  const shelfReady = ['idle', 'starting', 'ready'].includes(shelf.status.state);
  const shared = shelf.state?.shelf;
  const previous = useRef<typeof shared>(undefined);
  useEffect(() => {
    if (shared && previous.current && shared.some(item => !previous.current!.some(old => old.id === item.id))) react('happy');
    previous.current = shared;
  }, [shared, react]);
  useEffect(() => {
    if (!native) return;
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter' || payload.type === 'over') { setDropping(true); return; }
      setDropping(false);
      if (payload.type !== 'drop' || !payload.paths.length) return;
      touch(); setPanel(null);
      if (!shelfReady) { say('文件架还没准备好，请稍后重试。'); return; }
      say('正在上架 ' + payload.paths.length + ' 项…');
      void publish(payload.paths, shelfRetention()).catch(e => { react('worried'); say(String(e), 6000); });
    });
    return () => { void off.then(stop => stop()); };
  }, [shelfReady, say, touch, react]);

  useEffect(() => {
    if (!native) return;
    const off = listen<string>('pet://open', ({ payload }) => {
      if (payload !== 'battery') return;
      touch(); setPanel('battery'); void refreshBattery();
    });
    return () => { void off.then(stop => stop()); };
  }, [touch]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPanel(null); };
    const onBlur = () => { setPanel(null); press.current = null; };
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('blur', onBlur); };
  }, []);
  const expanded = panel !== null;
  useEffect(() => { if (native) void invoke('pet_expand', { expanded }).catch(() => say('无法调整桌宠窗口。')); }, [expanded, options.scale, look, say]);

  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { x: e.screenX, y: e.screenY, dragging: false };
  }
  function onPointerMove(e: React.PointerEvent) {
    const p = press.current;
    if (!p || p.dragging || !native || !(e.buttons & 1)) return;
    if (Math.abs(e.screenX - p.x) + Math.abs(e.screenY - p.y) > DRAG_THRESHOLD) {
      p.dragging = true;
      touch(); setPanel(null); setDragging(true); speak('drag', 2500);
      e.currentTarget.releasePointerCapture(e.pointerId);
      endDragSoon(600);
      void getCurrentWindow().startDragging().catch(() => { endDragSoon(0); say('拖动失败，请重试。'); });
    }
  }
  function toggleMenu() {
    touch(); setOneShot('poke'); setPanel(v => v ? null : 'menu');
  }
  function onPointerUp() {
    const p = press.current;
    press.current = null;
    if (p && !p.dragging) toggleMenu();
  }
  const open = (page: string) => {
    touch(); setPanel(null);
    if (native) void invoke('show_console', { page }).catch(() => say('无法打开控制台。'));
  };
  const low = options.badge && weakest(devices ?? []);
  const scale = options.scale / 100;
  const waiting = shelfReady && shelf.state?.devices.some(d => d.online && d.paired && d.files.length);

  return <div className={'pet-stage' + (options.still ? ' still' : '')}>
    <div className="pet-top">
      {panel === 'menu' ? <div className="pet-panel" role="group" aria-label="桌宠菜单">
        <button onClick={() => open('Home')}><NavIcon name="Home"/>控制台概览</button>
        <button onClick={() => open('Pet')}><NavIcon name="Pet"/>桌宠设置</button>
        <button onClick={() => { setPanel('battery'); void refreshBattery(); }}><NavIcon name="Battery"/>设备电量</button>
        <button onClick={() => open('Shelf')}><NavIcon name="Shelf"/>文件架{waiting ? ' · 有可取文件' : ''}</button>
        <button onClick={() => open('Workspaces')}><NavIcon name="Workspaces"/>Notion 工作区</button>
        <hr/>
        <div className="pet-exit"><button onClick={() => { setPanel(null); void change('visible', false); }}>隐藏桌宠</button>
          <button onClick={() => { if (native) void invoke('quit_app'); }}>退出应用</button></div>
      </div> : panel === 'battery' ? <div className="pet-panel battery-panel">
        <div className="panel-head"><strong>设备电量</strong><button aria-label="返回" onClick={() => setPanel('menu')}>‹</button></div>
        {battery.error ? <p className="panel-note">{battery.error}</p> : !devices ? <p className="panel-note">读取中…</p>
          : !devices.length ? <p className="panel-note">没有发现无线设备</p>
          : <ul>{devices.map(d => <li key={d.key} className={isLow(d) ? 'low' : !d.connected || d.asleep ? 'off' : ''}>
            <span className="dev-icon">{kindIcon[d.kind]}</span>
            <span className="dev-name" title={d.name + ' · ' + d.via}>{d.name}</span>
            <span className="dev-level">{!d.connected ? '未连接' : d.asleep ? '休眠' : (d.charging ? '⚡' : '') + levelText(d)}</span>
            {d.connected && !d.asleep && knownPercent(d) && <i style={{ width: d.percent + '%' }} />}
          </li>)}</ul>}
        <button onClick={() => open('Battery')}>查看全部设备 ›</button>
      </div> : dropping || bubble ? <div className="pet-bubble" role="status">{dropping ? shelfReady ? '松开即可上架 · ' + durations[shelfRetention()] : '文件架尚未就绪' : bubble}</div> : null}
    </div>
    <div className={'pet-body-wrap' + (dropping ? ' dropping' : '')} role="button" aria-label="桌宠菜单" aria-expanded={expanded} tabIndex={0}
      style={{ width: Math.round((look?.width ?? 150) * scale), height: Math.round((look?.height ?? 140) * scale) }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { press.current = null; }}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleMenu(); } }}
      onDoubleClick={() => { touch(); setPanel(null); react('happy'); speak('happy'); }}
      onContextMenu={e => { e.preventDefault(); touch(); setPanel('menu'); }}>
      {low && <div className={'pet-badge' + (isLow(low) ? ' low' : '')}>{kindIcon[low.kind]} {low.charging ? '⚡' : ''}{levelText(low)}</div>}
      {look ? <Sprite key={look.id} look={look} state={currentState(mood, oneShot, dragging)} visible={visible} still={options.still}
        onDone={() => setOneShot(null)} onFailure={() => { setLook(null); lookRef.current = null; say('角色帧读取失败，暂时使用内置形象。'); }} />
        : <Creature mood={mood} still={options.still || !visible || mood === 'sleepy'}/>}
    </div>
  </div>;
}
