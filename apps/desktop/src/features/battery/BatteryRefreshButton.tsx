import { refreshBattery, useBattery } from './useBattery.js';

export function BatteryRefreshButton() {
  const { pending } = useBattery();
  return <button disabled={pending} onClick={() => void refreshBattery()}>{pending ? '读取中…' : '立即读取'}</button>;
}
