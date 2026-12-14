import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { listen } from '@tauri-apps/api/event';
import { isLow, kindIcon, knownPercent, levelText, newlyLow, weakest } from '../features/battery/rules.js';
import { refreshBattery, useBattery } from '../features/battery/useBattery.js';
import { publish } from '../features/shelf/api.js';
import { validRetention } from '../features/shelf/format.js';
import { useShelf } from '../features/shelf/useShelf.js';
import { chatEvent, currentState, DEFAULT_LINES, line, variants, type LineEvent, type Look, type PetState } from './look.js';
import { Sprite } from './Sprite.js';
import { Mark } from './Reaction.js';
import { usePetGestures } from './usePetGestures.js';
import timing from './interaction.json';
import type { Mood } from './Creature.js';
import { builtinLook } from './motion.js';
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
  const [concern, setConcern] = useState(false);
  const warned = useRef(new Set<string>());
  const bubbleTimer = useRef<number | undefined>(undefined);
  const reactionTimer = useRef<number | undefined>(undefined);
  const [replay, setReplay] = useState(0);
  const press = useRef<{ x: number; y: number; id: number; dragging: boolean } | null>(null);
  const released = useRef(false);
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
  // A cached low reading must not keep the pet in its warning pose indefinitely.
  const mood: Mood = concern ? 'worried' : sleeping ? 'sleepy' : 'idle';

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
  const react = useCallback((face: 'happy' | 'worried', duration = 5000) => {
    if (face === 'happy') {
      setOneShot('happy');
      setReplay(n => n + 1);
      return;
    }
    setConcern(true);
    window.clearTimeout(reactionTimer.current);
    reactionTimer.current = window.setTimeout(() => setConcern(false), duration);
  }, []);
  const touch = useCallback(() => {
    setLastTouch(Date.now());
    if (sleeping) { setSleeping(false); speak('wake', 3000); }
  }, [sleeping, speak]);
  useEffect(() => () => {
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

  useEffect(() => {
    if (!visible || ((oneShot === 'fidget' || oneShot === 'hover') && mood !== 'idle')) setOneShot(null);
  }, [visible, mood, oneShot]);

  useEffect(() => {
    if (!visible || panel || dragging || oneShot || mood !== 'idle' || !options.sleep) return;
    const timer = window.setTimeout(() => { setSleeping(true); speak('sleep', 3000); },
      Math.max(0, lastTouch + options.sleep * 60_000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [visible, panel, dragging, oneShot, mood, options.sleep, lastTouch, speak]);
  useEffect(() => {
    if (!visible || options.still || panel || mood !== 'idle' || oneShot || dragging) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !variants(look ?? builtinLook, 'fidget').length) return;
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
    if (fresh.length) {
      react('worried', 12_000);
      say(fresh.map(d => d.name + ' 电量低（' + levelText(d) + '），记得充电！').join('\n'), 12_000);
    }
  }, [devices, visible, say, react]);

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
  const expanded = panel !== null;
  const scale = (status?.displayScale ?? options.scale) / 100;
  const width = Math.round((look?.width ?? 150) * scale);
  const height = Math.round((look?.height ?? 140) * scale);
  const gestures = usePetGestures(visible && !expanded && !dropping && !dragging, Math.min(width, height), event => {
    if (dragging || dropping || !visible) return false;
    if (event === 'hover') {
      if (mood === 'sleepy' || press.current || panel) return false;
      // Acknowledge the pointer without interrupting a notification or action.
      if (oneShot || mood === 'worried') return true;
    } else {
      touch();
      setPanel(null);
    }
    const pack = look ?? builtinLook;
    const action = event === 'petting' && !variants(pack, event).length ? 'happy' : event;
    if (variants(pack, action).length) {
      setOneShot(action);
      setReplay(n => n + 1);
    }
    if (event === 'happy' || event === 'petting') speak(event, 2600);
    return true;
  });
  const { leave } = gestures;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPanel(null); };
    const onBlur = () => { leave(); setPanel(null); press.current = null; released.current = false; };
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('blur', onBlur); };
  }, [leave]);
  const selected = useRef<string | undefined>(undefined);
  useEffect(() => {
    // The first async status read is not a new visit. A real pack change
    // does cancel an in-flight preview, even if the cursor has not moved.
    if (selected.current !== undefined && selected.current !== status?.look.id) leave();
    selected.current = status?.look.id;
  }, [status?.look.id, leave]);
  useEffect(() => { if (native) void invoke('pet_expand', { expanded }).catch(() => say('无法调整桌宠窗口。')); }, [expanded, options.scale, look, say]);

  function onPointerDown(e: React.PointerEvent) {
    if (!e.isPrimary || dragging) return;
    leave();
    released.current = false;
    if (e.button !== 0) return;
    touch();
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { x: e.screenX, y: e.screenY, id: e.pointerId, dragging: false };
  }
  function onPointerMove(e: React.PointerEvent) {
    const p = press.current;
    if (!p) { gestures.move(e); return; }
    if (p.id !== e.pointerId || p.dragging || !native || !(e.buttons & 1)) return;
    if (Math.abs(e.screenX - p.x) + Math.abs(e.screenY - p.y) > DRAG_THRESHOLD) {
      p.dragging = true;
      setPanel(null); setOneShot(null); setDragging(true); speak('drag', 2500);
      e.currentTarget.releasePointerCapture(e.pointerId);
      void invoke('pet_drag').catch(() => say('拖动失败，请重试。')).finally(() => {
        press.current = null;
        touch(); setDragging(false); setOneShot('land'); speak('land', 2500);
      });
    }
  }
  function showMenu() {
    if (dragging) return;
    leave(); touch(); setPanel('menu');
  }
  function onPointerUp(e: React.PointerEvent) {
    const p = press.current;
    if (!p || p.id !== e.pointerId || e.button !== 0) return;
    press.current = null;
    released.current = !p.dragging;
  }
  function tap(count: number) {
    // A window move can synthesize a click on release. Only a completed
    // press, keyboard action or assistive activation may interact.
    if (count && !released.current) return;
    released.current = false;
    if (panel) { setPanel(null); return; }
    gestures.respond(count > 0 && count % 2 === 0 ? 'happy' : 'poke');
  }
  const open = (page: string) => {
    touch(); setPanel(null);
    if (native) void invoke('show_console', { page }).catch(() => say('无法打开控制台。'));
  };
  const low = options.badge && gestures.peek && !expanded && weakest(devices ?? []);
  const mark = gestures.mark;
  const waiting = shelfReady && shelf.state?.devices.some(d => d.online && d.paired && d.files.length);

  return <div className={'pet-stage' + (options.still ? ' still' : '') + (panel ? ' menu-open' : '')}>
    <div className="pet-top">
      {panel === 'menu' ? <div className="pet-panel" role="group" aria-label="桌宠菜单">
        <button onClick={() => open('Home')}><NavIcon name="Home"/>控制台概览</button>
        <button onClick={() => open('Pet')}><NavIcon name="Pet"/>桌宠设置</button>
        <button onClick={() => open('Library')}><NavIcon name="Library"/>桌宠图鉴</button>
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
    <div className={'pet-body-wrap' + (dropping ? ' dropping' : '')} role="button" aria-label="桌宠互动" tabIndex={0}
      aria-description="单击轻触，双击逗玩，来回滑动抚摸，右键或 Shift+F10 打开菜单" aria-keyshortcuts="Enter Space Shift+F10"
      style={{ width, height }}
      onPointerEnter={gestures.enter} onPointerLeave={leave}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onPointerCancel={() => { press.current = null; released.current = false; leave(); }}
      onClick={e => tap(e.detail)}
      onKeyDown={e => {
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); showMenu(); }
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) tap(0); }
      }}
      onContextMenu={e => { e.preventDefault(); showMenu(); }}>
      {mark && !expanded && !dragging && <div className={'pet-reaction' + (look ? ' pack-mark' : '')} aria-hidden="true" key={mark.id}
        data-reaction={mark.kind} style={{ width: Math.max(22, Math.min(54, width * .21)), animationDuration: timing.markMs + 'ms' }}>
        <Mark reaction={mark.kind}/>
      </div>}
      {low && <div className={'pet-badge' + (isLow(low) ? ' low' : '')}>{kindIcon[low.kind]} {low.charging ? '⚡' : ''}{levelText(low)}</div>}
      <Sprite key={look?.id ?? status?.look.id ?? ''} look={look ?? builtinLook} pet={status?.look.id} replay={replay}
        state={currentState(mood, oneShot, dragging)} visible={visible} still={options.still}
        onDone={() => setOneShot(null)} onFailure={() => { setLook(null); lookRef.current = null; say('角色帧读取失败，暂时使用内置形象。'); }} />
    </div>
  </div>;
}
