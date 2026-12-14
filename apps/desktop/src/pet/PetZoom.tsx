import { useId, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Creature } from './Creature.js';
import { usePet } from './usePet.js';
import './zoom.css';

const min = 50, max = 400, step = 5;
const presets = [100, 150, 200, 300, 400];
type Zoom = { value: number; preview: boolean };

/** Keep one host resize in flight. Drag samples never write to the preferences file. */
export function PetZoom({ pet }: { pet: ReturnType<typeof usePet> }) {
  const { status, change, busy } = pet;
  const id = useId();
  const [draft, setDraft] = useState<number>();
  const [error, setError] = useState('');
  const dragging = useRef(false);
  const next = useRef<Zoom | null>(null);
  const sending = useRef(false);
  const saved = status?.options.scale ?? 100;
  const value = draft ?? saved;
  const actual = draft ?? status?.displayScale ?? saved;
  const disabled = !status || (busy && !sending.current);

  async function resize(percent: number, preview = false) {
    const result = Math.max(min, Math.min(max, percent));
    setDraft(result);
    next.current = { value: result, preview };
    if (sending.current) return;
    sending.current = true;
    setError('');
    try {
      while (next.current) {
        const job: Zoom = next.current;
        next.current = null;
        if (job.preview) {
          try { await invoke('pet_control', { action: 'zoom_preview', value: job.value }); }
          catch { setError('实时预览暂不可用，松开滑块后将应用大小。'); }
        } else {
          if (await change('scale', job.value)) setError('');
          if (!next.current) setDraft(undefined);
        }
      }
    } finally { sending.current = false; }
  }

  function finish(input: HTMLInputElement) {
    if (dragging.current) {
      dragging.current = false;
      void resize(input.valueAsNumber);
    }
  }

  if (pet.native && !status) {
    return <p className="zoom-loading" role="status">{pet.error ? '暂时无法读取桌宠大小。' : '正在读取桌宠大小…'}</p>;
  }
  return <div className="pet-zoom">
    <div className="zoom-caption">
      <label htmlFor={id}>桌宠大小</label>
      <output htmlFor={id}>{value}%</output>
    </div>
    <div className="zoom-slider">
      <button type="button" aria-label="缩小桌宠" disabled={disabled || value <= min} onClick={() => void resize(value - step)}>−</button>
      <input id={id} type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        aria-valuetext={value + '%'} aria-describedby={id + '-hint'}
        onPointerDown={e => { if (e.button === 0) { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); } }}
        onPointerUp={e => finish(e.currentTarget)} onLostPointerCapture={e => finish(e.currentTarget)}
        onBlur={e => finish(e.currentTarget)} onChange={e => void resize(e.currentTarget.valueAsNumber, dragging.current)}/>
      <button type="button" aria-label="放大桌宠" disabled={disabled || value >= max} onClick={() => void resize(value + step)}>+</button>
    </div>
    <div className="zoom-presets" role="group" aria-label="常用倍率">
      {presets.map(n => <button key={n} type="button" disabled={disabled} title={n === 100 ? '恢复原始大小' : undefined}
        aria-pressed={value === n} onClick={() => void resize(n)}>{n}%</button>)}
    </div>
    <small id={id + '-hint'}>{actual < value ? '已适配当前屏幕，实际显示 ' + actual + '%' :
      '可调 50% – 400%'}{status && ' · ' + Math.round(status.look.width * actual / 100) + ' × ' + Math.round(status.look.height * actual / 100) + ' 逻辑像素'}</small>
    {status?.look.lighting && <div className="lighting-options">
      <span>本地角色光照</span>
      <div className="zoom-presets" role="group" aria-label="本地角色光照">
        <button type="button" aria-pressed={status.look.lighting === 'toon'} disabled={busy || draft !== undefined}
          onClick={() => void change('originalLighting', false)}>卡通高清</button>
        <button type="button" aria-pressed={status.look.lighting === 'original'} disabled={busy || draft !== undefined}
          onClick={() => void change('originalLighting', true)}>原版光照</button>
      </div>
      <small>适用于提供两种光照的本地角色，两种风格共用同一套动作。</small>
    </div>}
    {error && <p role="alert" className="form-error">{error}</p>}
  </div>;
}

/** Settings uses only the active thumbnail. No animated preview or gallery scan. */
export function PetZoomCard() {
  const pet = usePet();
  const look = pet.status?.look;
  const [failed, setFailed] = useState('');
  return <section className="card zoom-settings"><h2>桌宠显示</h2>
    <div className="zoom-layout">
      <PetZoom pet={pet}/>
      {look && <figure className="zoom-sample">
        <div>{look.frame && failed !== look.frame ?
          <img src={look.frame} alt="" decoding="async" draggable={false} onError={() => setFailed(look.frame!)}/> :
          <Creature pet={look.id} mood="idle" still/>}</div>
        <figcaption title={look.name}>{look.name}</figcaption>
      </figure>}
    </div>
    {pet.error && <p role="alert" className="form-error">{pet.error}</p>}
  </section>;
}
