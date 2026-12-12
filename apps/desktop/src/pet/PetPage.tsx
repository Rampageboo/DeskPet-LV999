import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Creature } from './Creature.js';
import { defaults, usePet } from './usePet.js';
import { NavIcon } from '../components/NavIcon.js';

export function Companion({ open }: { open?: () => void }) {
  const { status, native, busy, change, error } = usePet();
  const [packs, setPacks] = useState<[string, string][]>([]);
  const [scan, setScan] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [badFrame, setBadFrame] = useState<string>();
  const look = status?.look;
  const options = status?.options ?? defaults;
  const disabled = !status || busy;
  useEffect(() => {
    if (open || !native) return;
    let alive = true;
    setScanning(true);
    setScanError('');
    void invoke<[string, string][]>('pet_packs').then(value => { if (alive) setPacks(value); })
      .catch(e => { if (alive) setScanError(String(e)); }).finally(() => { if (alive) setScanning(false); });
    return () => { alive = false; };
  }, [!!open, scan, native, look?.id]);
  const toggle = (id: 'chat' | 'badge' | 'still' | 'strip' | 'compatibility' | 'shelfOnDemand', label: string, hint: string) =>
    <label className="preference"><span>{label}<small>{hint}</small></span>
      <input type="checkbox" role="switch" disabled={disabled} checked={id === 'strip' ? !!status?.strip : options[id]}
        onChange={e => void change(id, e.currentTarget.checked)} /></label>;
  return <>
    <section className="companion">
      <div className="pet-portrait">
        {look?.frame && look.frame !== badFrame
          ? <img alt={look.name} src={look.frame} onError={() => setBadFrame(look.frame!)} />
          : <Creature mood="idle" still={options.still}/>}
      </div>
      <div className="pet-summary">
        <div className="companion-name"><h2>{look?.name ?? 'DeskPet LV999'}</h2>
          {status && <span className={'pet-presence' + (status.visible ? ' shown' : '')}>{status.visible ? '桌面显示中' : '已隐藏'}</span>}</div>
        <p>{!native ? '请在桌面应用中管理桌宠。' : !status ? '正在读取桌宠状态…' : status.visible
          ? '单击打开菜单，双击摸摸头。把文件拖给我，就能分享给配对设备。' : '桌宠已隐藏。电量监测和正在进行的共享会继续运行。'}</p>
        {look?.frame && look.frame === badFrame && <p role="alert">无法读取角色帧，暂时显示内置形象。</p>}
        <div className="workspace-actions">
          {open && <button className="primary" onClick={open}><NavIcon name="Pet"/>管理桌宠</button>}
          <button disabled={disabled} onClick={() => void change('visible', !status?.visible)}>{status?.visible ? '隐藏桌宠' : '显示桌宠'}</button>
          {!open && <button disabled={disabled} onClick={() => void change('reset')}>找回桌宠</button>}
        </div>
      </div>
    </section>
    {error && <p role="alert" className="form-error">{error}</p>}
    {!open && <div className="pet-layout">
      <section className="card">
        <h2>形象与尺寸</h2>
        <label className="preference">角色包<select value={look?.id ?? ''} disabled={disabled || scanning}
          onChange={e => void change('look', e.currentTarget.value)}>
          <option value="">内置小猫</option>
          {look?.id && !packs.some(([id]) => id === look.id) && <option value={look.id}>{look.name}</option>}
          {packs.map(([id, name]) => <option key={id} value={id}>{name === id ? id : name + ' · ' + id}</option>)}
        </select></label>
        <label className="preference">桌宠大小<select value={options.scale} disabled={disabled} onChange={e => void change('scale', Number(e.currentTarget.value))}>
          {[75, 100, 125, 150].map(n => <option key={n} value={n}>{n}%</option>)}
        </select></label>
        {toggle('compatibility', '使用兼容渲染', '遇到显示问题时开启。兼容渲染需要常驻 WebView2。')}
        {status && <p className="card-note" role="status">{status.lightweight ? '轻量渲染中 · 入睡后暂停动画' : options.compatibility ? '兼容渲染中 · WebView2' : '此角色包使用 WebView2，纯 PNG 序列可用轻量渲染。'}</p>}
        <div className="pack-tools">
          <p>将含有 pack.json 和动画帧的角色文件夹放入形象目录，然后重新扫描。</p>
          <div className="workspace-actions"><button disabled={disabled} onClick={() => void change('folder')}>打开形象目录</button>
            <button disabled={disabled || scanning} onClick={() => setScan(v => v + 1)}>{scanning ? '扫描中…' : '重新扫描'}</button></div>
          <p role="status">{scanError || (status && !scanning ? '发现 ' + packs.length + ' 个可用的本地角色包' : '')}</p>
        </div>
      </section>
      <section className="card">
        <h2>互动与提醒</h2>
        <label className="preference">闲置后入睡<select disabled={disabled} value={options.sleep} onChange={e => void change('sleep', Number(e.currentTarget.value))}>
          {[5, 15, 30, 0].map(n => <option key={n} value={n}>{n ? n + ' 分钟' : '从不'}</option>)}
        </select></label>
        {toggle('chat', '日常对话', '关闭后仍会收到电量和文件架通知')}
        {toggle('still', '减少动画', '保留表情变化，跟随系统的减少动态效果设置')}
        {toggle('badge', '桌宠电量角标', '显示当前电量最低的设备')}
        {toggle('strip', '任务栏电量条', '全屏时自动隐藏')}
        {toggle('shelfOnDemand', '文件架按需启动', '下次启动生效。打开文件架或拖入文件前，其他电脑无法发现本机。启动共享后会持续到退出应用。')}
      </section>
    </div>}
  </>;
}
