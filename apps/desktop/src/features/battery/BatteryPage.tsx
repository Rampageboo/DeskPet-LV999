import { useState } from 'react';
import { deviceState, filterDevices, isLow, kindIcon, knownPercent, levelText, type BatteryFilter } from './rules.js';
import { useBattery } from './useBattery.js';
import { BatteryRefreshButton } from './BatteryRefreshButton.js';
import './battery.css';

const filters: { id: BatteryFilter; label: string }[] = [
  { id: 'all', label: '全部设备' }, { id: 'connected', label: '已连接' }, { id: 'low', label: '需要充电' }, { id: 'charging', label: '正在充电 / 已充满' },
];

/** Every device the readers know about, connected ones first. */
export function BatteryPage() {
  const reading = useBattery();
  const [filter, setFilter] = useState<BatteryFilter>('all');
  const [search, setSearch] = useState('');
  const all = reading.devices ?? [];
  const devices = filterDevices(all, filter, search);
  const low = all.filter(isLow).length;
  const connected = all.filter(d => d.connected).length;
  return <section className="battery-page" aria-label="无线设备电量" aria-busy={reading.pending}>
    {reading.error ? <div className="callout error" role="alert"><h2>电量暂时不可用</h2><p>{reading.error}</p>
      {reading.devices ? <p>下方保留上次读数，刷新成功后会更新。</p> : null}<BatteryRefreshButton /></div> : null}
    <div className="battery-summary">
      <div><span>已连接</span><strong>{connected}<small> / {all.length} 台</small></strong></div>
      <div className={low ? 'needs-charge' : ''}><span>需要充电</span><strong>{low}<small> 台</small></strong></div>
      <div><span>读取状态</span><strong className="battery-read-state" role="status">{reading.pending ? '正在读取…' : reading.error ? '读取失败' : reading.at ? '已更新' : '等待桌面应用'}</strong>
        {reading.at ? <time dateTime={new Date(reading.at * 1000).toISOString()}>{new Date(reading.at * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time> : null}</div>
    </div>
    <div className="battery-toolbar">
      <div className="battery-filters" role="group" aria-label="筛选设备">{filters.map(f => <button key={f.id} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}</div>
      <label className="battery-search"><span className="battery-sr-only">搜索设备名称或连接方式</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索设备或连接方式" /></label>
    </div>
    {!reading.devices && reading.pending ? <p role="status" className="loading">正在读取设备，接收器唤醒可能需要几秒钟…</p>
      : devices.length ? <ul className="device-list">{devices.map(d => <li key={d.key} className={`card device ${!d.connected ? 'off' : isLow(d) ? 'low' : d.charging ? 'charging' : ''}`}>
        <span className="device-icon" aria-hidden="true">{kindIcon[d.kind]}</span>
        <div className="device-name"><strong title={d.name}>{d.name || '未命名设备'}</strong><small>{d.via}{d.detail ? ` · ${d.detail}` : ''}{d.asleep ? ' · 非实时读数' : ''}</small></div>
        <span className="device-state">{deviceState(d)}</span>
        <span className="device-level" title={!knownPercent(d) && d.level ? '设备仅提供电量等级，未提供百分比' : undefined}>{d.connected ? levelText(d) : '—'}</span>
        {d.connected && knownPercent(d) ? <span className="meter" role="meter" aria-label={`${d.name}电量${d.asleep ? '（上次读数）' : ''}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={d.percent}><i style={{ width: `${d.percent}%` }} /></span> : null}
      </li>)}</ul>
      : reading.devices ? <div className="empty"><h2>{all.length ? '没有符合条件的设备' : '没有发现支持的无线设备'}</h2><p>{all.length ? '试试其他筛选条件，或清空搜索。' : '唤醒设备并确认已连接，然后点击“立即读取”。支持 Windows 蓝牙电量、罗技 HID++ 和已适配的 ROG 接收器。'}</p>
        {all.length ? <button onClick={() => { setFilter('all'); setSearch(''); }}>显示全部设备</button> : null}</div> : null}
    <p className="page-note">每分钟自动读取一次。电量 ≤ 15% 或设备报告低电量时提醒；充电、未连接和暂未响应的设备不会触发提醒。设备只报告电量等级时，显示等级而非百分比。任务栏电量条可在托盘菜单中开关。</p>
  </section>;
}
