import {useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
type DesktopInfo={installed:boolean;autostart:boolean;automatic_checks:boolean;version:string;executable:string;update:{phase:string;version?:string;notes?:string;message?:string;downloaded?:number;total?:number}};
export function useDesktopFeatures(){
 const native=Boolean((window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label),started=useRef(false);
 const [info,setInfo]=useState<DesktopInfo|null>(null),[error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false);
 async function refresh(){if(!native)return;const value=await invoke<DesktopInfo>('desktop_settings');setInfo(value);return value;}
 async function action(command:string,args?:Record<string,unknown>){setBusy(true);setError(null);try{await invoke(command,args);await refresh();}catch(e){setError(String(e));}finally{setBusy(false);}}
 useEffect(()=>{if(!native)return;let alive=true;void refresh().then(value=>{if(alive&&value?.automatic_checks&&!started.current){started.current=true;void action('check_app_update');}}).catch(e=>{if(alive)setError(String(e));});const timer=setInterval(()=>{void refresh().catch(()=>{});},2000);const checks=setInterval(()=>{void refresh().then(value=>{if(alive&&value?.automatic_checks)void action('check_app_update');}).catch(()=>{});},6*60*60*1000);return()=>{alive=false;clearInterval(timer);clearInterval(checks);};},[native]);
 return{info,error,busy,native,action};
}
export type DesktopFeatures=ReturnType<typeof useDesktopFeatures>;
export function UpdateNotice({desktop,onOpen}:{desktop:DesktopFeatures;onOpen:()=>void}){return desktop.info?.update.phase==='available'?<div className="setup-banner"><span>DeskPet LV999 {desktop.info.update.version} 可以更新了。</span><button onClick={onOpen}>查看更新</button></div>:null;}
export function DesktopSettings({desktop}:{desktop:DesktopFeatures}){
 const {info,error,busy,action}=desktop;if(!desktop.native)return <p>这些设置只在桌面应用里可用。</p>;
 if(!info)return <p role="status">{error??'正在读取设置…'}</p>;
 const update=info.update,working=busy||['checking','downloading','installing'].includes(update.phase);
 return <section className="desktop-settings"><h2>启动与更新</h2>{error?<p role="alert" className="backend-error">{error}</p>:null}
 <label className="desktop-setting"><input type="checkbox" checked={info.autostart} disabled={busy||!info.installed&&!info.autostart} onChange={e=>void action('set_autostart',{enabled:e.target.checked})}/><span>开机自动启动</span></label>
 <label className="desktop-setting"><input type="checkbox" checked={info.automatic_checks} disabled={busy} onChange={e=>void action('set_update_checks',{enabled:e.target.checked})}/><span>自动检查更新</span></label>
 {!info.installed?<p>安装版才能开机启动和自动更新。</p>:null}
 <div className="workspace-actions"><button disabled={working} onClick={()=>void action('check_app_update')}>{update.phase==='checking'?'检查中…':'检查更新'}</button>{update.phase==='available'?<button className="primary" disabled={working||!info.installed} onClick={()=>void action('install_app_update')}>更新到 {update.version} 并重启</button>:null}</div>
 <p role="status">{update.phase==='up_to_date'?'已经是最新版本。':update.phase==='available'?`可以更新到 ${update.version}。`:update.phase==='downloading'?`正在下载更新… ${Math.round((update.downloaded??0)/1024/1024)} MB${update.total?' / '+Math.round(update.total/1024/1024)+' MB':''}`:update.phase==='installing'?'正在安装更新并重启…':update.message??''}</p>
 {update.notes?<details><summary>更新说明</summary><p className="release-notes">{update.notes}</p></details>:null}
 </section>;
}
