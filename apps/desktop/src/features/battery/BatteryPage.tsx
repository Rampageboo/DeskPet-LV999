import { isLow, kindIcon, levelText, type BatteryDevice } from './rules.js';
import { useBattery } from './useBattery.js';

const order = (d: BatteryDevice) => (d.connected ? 0 : 1);

/** Every device the readers know about, connected ones first. */
export function BatteryPage() {
  const reading = useBattery();
  if (reading.error) return <div className="callout error"><h2>读取失败</h2><p>{reading.error}</p></div>;
  if (!reading.devices) return <p role="status" className="loading">读取中…</p>;
  const devices = [...reading.devices].sort((a, b) => order(a) - order(b));
  return <>
    {devices.length ? <ul className="device-list">{devices.map(d => {
      const state = !d.connected ? '未连接' : d.charging ? '充电中' : d.full ? '已充满' : d.asleep ? '休眠' : isLow(d) ? '电量低' : '使用中';
      return <li key={d.key} className={`card device ${!d.connected ? 'off' : isLow(d) ? 'low' : d.charging ? 'charging' : ''}`}>
        <span className="device-icon" aria-hidden="true">{kindIcon[d.kind]}</span>
        <div className="device-name"><strong title={d.name}>{d.name}</strong><small>{d.via}{d.detail ? ` · ${d.detail}` : ''}</small></div>
        <span className="device-state">{state}</span>
        <span className="device-level">{d.connected ? levelText(d) : '—'}</span>
        {d.connected && d.percent >= 0 ? <span className="meter"><i style={{ width: `${d.percent}%` }} /></span> : null}
      </li>;
    })}</ul> : <div className="empty"><p>没有发现无线设备</p><small>支持蓝牙设备和罗技接收器；其他品牌的接收器会陆续加入。</small></div>}
    <p className="page-note">每分钟自动读取一次，低于 15% 时桌宠会提醒你。任务栏电量条可以在托盘菜单里开关。{reading.at ? ` 上次读取：${new Date(reading.at * 1000).toLocaleTimeString()}` : ''}</p>
  </>;
}
