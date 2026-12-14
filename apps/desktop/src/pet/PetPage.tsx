import { useState } from 'react';
import { Creature } from './Creature.js';
import { PetZoom } from './PetZoom.js';
import { defaults, usePet } from './usePet.js';
import { NavIcon } from '../components/NavIcon.js';

export function Companion({ open, library }: { open?: () => void; library?: () => void }) {
  const pet = usePet();
  const { status, native, busy, change, error } = pet;
  const [badFrame, setBadFrame] = useState<string>();
  const look = status?.look;
  const options = status?.options ?? defaults;
  const disabled = !status || busy;
  const toggle = (id: 'chat' | 'badge' | 'still' | 'strip' | 'compatibility' | 'shelfOnDemand' | 'alwaysOnTop', label: string, hint: string) =>
    <label className="preference"><span>{label}<small>{hint}</small></span>
      <input type="checkbox" role="switch" disabled={disabled} checked={id === 'strip' ? !!status?.strip : options[id]}
        onChange={e => void change(id, e.currentTarget.checked)} /></label>;
  return <>
    <section className="companion">
      <div className="pet-portrait">
        {look?.frame && look.frame !== badFrame
          ? <img alt={look.name} src={look.frame} onError={() => setBadFrame(look.frame!)} />
          : <Creature pet={look?.id} mood="idle" still={options.still}/>}
      </div>
      <div className="pet-summary">
        <div className="companion-name"><h2>{look?.name ?? 'DeskPet LV999'}</h2>
          {status && <span className={'pet-presence' + (status.visible ? ' shown' : '')}>{status.visible ? '桌面显示中' : '已隐藏'}</span>}</div>
        <p>{!native ? '请在桌面应用中管理桌宠。' : !status ? '正在读取桌宠状态…' : status.visible
          ? '单击戳一戳，双击逗它开心。悬停时它会注意到你，不按键来回滑动就能抚摸。按住左键拖动，右键打开菜单。' : '桌宠已隐藏。正在进行的共享不受影响。'}</p>
        {look?.frame && look.frame === badFrame && <p role="alert">无法读取角色帧，暂时显示内置形象。</p>}
        <div className="workspace-actions">
          {open && <button className="primary" onClick={open}><NavIcon name="Pet"/>管理桌宠</button>}
          {library && <button className="primary" onClick={library}><NavIcon name="Library"/>打开桌宠图鉴</button>}
          <button disabled={disabled} onClick={() => void change('visible', !status?.visible)}>{status?.visible ? '隐藏桌宠' : '显示桌宠'}</button>
          {!open && <button disabled={disabled} onClick={() => void change('reset')}>找回桌宠</button>}
        </div>
      </div>
    </section>
    {error && <p role="alert" className="form-error">{error}</p>}
    {!open && <div className="pet-layout">
      <section className="card">
        <h2>形象与尺寸</h2>
        <PetZoom pet={pet}/>
        {toggle('alwaysOnTop', '桌宠置顶', '开启后始终浮在其他窗口上方。也可以在托盘菜单中切换。')}
        {toggle('compatibility', '使用兼容渲染', '遇到显示问题时开启。兼容渲染需要常驻 WebView2。')}
        {status && <p className="card-note" role="status">{status.lightweight ? '轻量渲染中 · 入睡后暂停动画' : options.compatibility ? '兼容渲染中 · WebView2' : '此角色包使用 WebView2，纯 PNG 序列可用轻量渲染。'}</p>}
        <p className="page-note">在桌宠图鉴中预览其他形象，或从本机添加新角色包。</p>
      </section>
      <section className="card">
        <h2>互动与提醒</h2>
        <label className="preference">闲置后入睡<select disabled={disabled} value={options.sleep} onChange={e => void change('sleep', Number(e.currentTarget.value))}>
          {[5, 15, 30, 0].map(n => <option key={n} value={n}>{n ? n + ' 分钟' : '从不'}</option>)}
        </select></label>
        {toggle('chat', '日常对话', '关闭后仍会收到电量和文件架通知')}
        {toggle('still', '减少动画', '保留表情变化，跟随系统的减少动态效果设置')}
        {toggle('badge', '悬停查看电量', '停留约 1 秒，短暂显示上次读数中电量最低的设备。移开即收起。')}
        {toggle('strip', '任务栏电量条', '在任务栏显示上次读数。可在「设备电量」页开启自动读取。')}
        {toggle('shelfOnDemand', '文件架按需启动', '下次启动生效。打开文件架或拖入文件前，其他电脑无法发现本机。启动共享后会持续到退出应用。')}
      </section>
    </div>}
  </>;
}
