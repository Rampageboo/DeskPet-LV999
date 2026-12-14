import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { NavIcon } from '../components/NavIcon.js';
import { Creature } from './Creature.js';
import { Sprite } from './Sprite.js';
import { variants, type Look, type PetState } from './look.js';
import { builtinLook, temporary } from './motion.js';
import { usePet } from './usePet.js';
import builtins from './builtins.json';
import './library.css';

type Pack = { id: string; name: string; frame: string | null; group: string | null; width: number; height: number; png: boolean; animations: number; transitions: number; frames: number };
type Scan = { packs: Pack[]; errors: { id: string; reason: string }[] };
type Entry = typeof builtins[number] & { local?: Pack };
const categories = [['all','全部'],['builtin','内置'],['local','本地'],['saved','收藏']] as const;
type Category = typeof categories[number][0];
const poses: [PetState, string][] = [
  ['idle', '待机'], ['hover', '悬停'], ['poke', '轻触'], ['petting', '抚摸'], ['happy', '开心'],
  ['fidget', '小动作'],
  ['drag', '拖起'], ['land', '落地'], ['worried', '担心'], ['sleep', '睡觉'],
];
const pageSize = 12;

function favorites(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('pet.favorites') ?? '[]');
    return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

function sceneStyle(entry: Entry) { return { '--tint': entry.color } as CSSProperties; }

function Portrait({ entry, children }: { entry: Entry; children?: ReactNode }) {
  const [bad, setBad] = useState('');
  const frame = entry.local?.frame;
  return <div className="pet-art" style={sceneStyle(entry)} data-scene={entry.id}>
    <svg className="pet-land" viewBox="0 0 300 160" preserveAspectRatio="none" aria-hidden="true">
      <circle cx="150" cy="104" r="83" fill="white" opacity=".34"/>
      <path d="M0 115Q35 88 104 116T223 111Q266 87 300 99V160H0Z" fill="var(--tint)" opacity=".24"/>
      <path d="M0 122Q64 151 154 129Q240 113 300 134V160H0Z" fill="white" opacity=".52"/>
      <path d="M38 47l3 8 8 3-8 3-3 8-3-8-8-3 8-3ZM229 26l2 6 6 2-6 2-2 6-2-6-6-2 6-2ZM254 93l3 8 8 3-8 3-3 8-3-8-8-3 8-3Z" fill="white" opacity=".96"/>
      <g fill="var(--tint)" opacity=".7"><circle cx="59" cy="102" r="3"/><circle cx="248" cy="63" r="2.7"/><circle cx="75" cy="32" r="2.4"/></g>
    </svg>
    <div className="pet-model">
      {children ?? (!entry.local ? <Creature pet={entry.id} mood="idle" still /> :
        frame && frame !== bad ? <img alt={entry.name} src={frame} loading="lazy" decoding="async" draggable={false} onError={() => setBad(frame)}/> :
          <span className="cover-failed">预览不可用</span>)}
    </div>
  </div>;
}

type Sample = { token: string; look: Look };

function Detail({ entry, wear, close, still, error }: {
  entry: Entry; wear: ReactNode; close: () => void; still: boolean; error: string;
}) {
  const [look, setLook] = useState<Look | null>(entry.local ? null : builtinLook);
  const [issue, setIssue] = useState('');
  const [visible, setVisible] = useState(!document.hidden);
  const [state, setState] = useState<PetState>('idle');
  const [replay, restart] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [large, setLarge] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const queue = useRef<PetState[]>([]);

  useEffect(() => {
    if (!entry.local) return;
    let alive = true, token = '';
    const release = (key: string) => { void invoke('pet_preview_close', { token: key }).catch(() => {}); };
    void invoke<Sample>('pet_preview', { id: entry.id }).then(data => {
      if (!alive) { release(data.token); return; }
      token = data.token;
      setLook(data.look);
    }).catch(e => { if (alive) setIssue(String(e)); });
    return () => { alive = false; if (token) release(token); };
  }, [entry]);

  useEffect(() => {
    const toggle = () => {
      if (document.hidden) window.clearTimeout(timer.current);
      setVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', toggle);
    return () => { document.removeEventListener('visibilitychange', toggle); window.clearTimeout(timer.current); };
  }, []);

  const available = (key: PetState) => !!look && variants(look, key).length > 0;
  const count = poses.filter(([key]) => available(key)).length;
  function select(value: PetState) {
    window.clearTimeout(timer.current);
    queue.current = [];
    setPlaying(false);
    setState(value);
    restart(n => n + 1);
  }
  function advance() {
    window.clearTimeout(timer.current);
    const next = queue.current.shift();
    setState(next ?? 'idle');
    if (!queue.current.length) setPlaying(false);
    restart(n => n + 1);
  }
  function demo() {
    if (playing) { select('idle'); return; }
    const steps: PetState[] = ['hover', 'poke', 'petting', 'happy', 'fidget', 'drag', 'land', 'worried', 'sleep', 'idle'];
    queue.current = steps.filter(available);
    setPlaying(true);
    advance();
  }
  function arrived() {
    if (queue.current.length && !temporary(state)) {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(advance, state === 'sleep' ? 1450 : 1100);
    }
  }
  return <div className={large ? 'preview-large' : undefined}>
    <Portrait entry={entry}>
      {look && !issue ? <Sprite look={look} pet={entry.id} state={state} replay={replay} still={still} visible={visible}
        onDone={advance} onArrive={arrived} onFailure={() => { select('idle'); setIssue('动作帧读取失败，请检查本地文件。'); }}/> : null}
    </Portrait>
    <button className="resize-preview" type="button" aria-label={large ? '缩小预览' : '放大预览'}
      title={large ? '缩小预览' : '放大预览'} onClick={() => setLarge(v => !v)}>
      <NavIcon name={large ? 'Collapse' : 'Expand'}/>
    </button>
    <button className="close-pet" aria-label="关闭预览" onClick={close}><NavIcon name="Close"/></button>
    <div className="detail-content">
      <div className="pet-caption"><div><h2 id="pet-detail-name">{entry.name}</h2>
        <small title={entry.local?.id}>{entry.local
          ? [entry.local.group || '本地角色包', entry.local.png ? 'PNG' : '兼容模式', entry.local.width + ' × ' + entry.local.height].join(' · ')
          : entry.description}</small></div>{wear}</div>
      {issue ? <p className="form-error" role="alert">{issue}</p> : !look ? <p role="status">正在读取动作…</p> : <>
        <div className="motion-bar">
          <span>{count} 种状态 · {Object.keys(look.transitions ?? {}).length} 段过渡</span>
          {count > 1 && <button type="button" className="play-demo" onClick={demo}>
            <NavIcon name={playing ? 'Stop' : 'Play'}/>{playing ? '停止演示' : '连播演示'}
          </button>}
        </div>
        <div className="motion-picker" role="group" aria-label="预览动作">
          {poses.map(([key, label]) => <button key={key} type="button" disabled={!available(key)}
            title={!available(key) ? '此角色包没有该动作' : undefined} aria-pressed={state === key}
            onClick={() => select(key)}>{key === 'idle' && state === 'sleep' ? '醒来' : label}</button>)}
        </div>
        {still && <p className="motion-note">已开启减少动画，仅显示各状态的静态姿势。</p>}
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  </div>;
}

export function PetLibrary({ settings }: { settings: () => void }) {
  const { status, native, change, busy, error } = usePet();
  const [scan, setScan] = useState<Scan>({ packs: [], errors: [] });
  const [revision, rescan] = useState(0);
  const [scanning, setScanning] = useState(native);
  const [scanError, setScanError] = useState('');
  const [saved, setSaved] = useState(favorites);
  const [saveError, setSaveError] = useState('');
  const [category, setCategory] = useState<Category>('all');
  const [group, setGroup] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [preview, setPreview] = useState<Entry | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const active = status?.look.id;

  useEffect(() => {
    if (!native) return;
    let alive = true;
    setScanning(true);
    setScanError('');
    void invoke<Scan>('pet_packs').then(data => {
      if (!alive) return;
      setScan(data);
      setGroup(g => data.packs.some(p => p.group === g) ? g : '');
    }).catch(e => { if (alive) setScanError(String(e)); })
      .finally(() => { if (alive) setScanning(false); });
    return () => { alive = false; };
  }, [native, revision]);

  useEffect(() => {
    if (preview) dialog.current?.showModal();
  }, [preview]);

  const groups = Array.from(new Set(scan.packs.map(p => p.group).filter((g): g is string => !!g)));
  const local: Entry[] = scan.packs.map((p, i) => ({
    id: p.id, name: p.name, local: p, color: builtins[(i + 3) % builtins.length].color,
    description: [p.group || '本地角色包', p.animations > 1 ? p.animations + ' 段动作' : p.frames > 1 ? p.frames + ' 帧待机' : '静态待机'].join(' · '),
  }));
  const entries: Entry[] = [...local, ...builtins];
  const lists = { all: entries, local, builtin: builtins, saved: entries.filter(e => saved.includes(e.id)) };
  const term = query.trim().toLocaleLowerCase();
  const filtered = (lists[category] as Entry[]).filter(e => (!group || e.local?.group === group) &&
    [e.name, e.id, e.description, e.local?.group].join(' ').toLocaleLowerCase().includes(term));
  const maxPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1);
  const shownPage = Math.min(page, maxPage);
  const slice = filtered.slice(shownPage * pageSize, (shownPage + 1) * pageSize);
  function turn(n: number) {
    setPage(n);
    top.current?.closest('main')?.scrollTo({ top: 0 });
  }
  function favorite(id: string) {
    const next = saved.includes(id) ? saved.filter(x => x !== id) : [...saved, id];
    setSaved(next);
    try { localStorage.setItem('pet.favorites', JSON.stringify(next)); setSaveError(''); }
    catch { setSaveError('本机无法保存收藏，本次使用期间仍然有效。'); }
  }
  async function wear(entry: Entry) {
    if (busy || switching !== null || !status) return;
    setSwitching(entry.id);
    try {
      if (await change('look', entry.id)) dialog.current?.close();
    } finally { setSwitching(null); }
  }
  const wearButton = (e: Entry) => <button type="button" className={active === e.id ? 'is-worn' : 'wear'}
    disabled={!status || busy || switching !== null || active === e.id}
    aria-label={(active === e.id ? '使用中 ' : '换上 ') + e.name} onClick={() => void wear(e)}>
    {switching === e.id ? '切换中…' : active === e.id ? <><NavIcon name="Check"/>使用中</> : '换上'}
  </button>;
  return <div className="pet-library" ref={top}>
    <div className="library-bar">
      <div role="group" aria-label="图鉴分类" className="pet-categories">
        {categories.map(([id,label]) => <button key={id} aria-pressed={category === id}
          onClick={() => { setCategory(id); setGroup(''); setPage(0); }}>{label}<span>{lists[id].length}</span></button>)}
      </div>
      <label className="pet-search"><NavIcon name="Search"/><input type="search" aria-label="搜索桌宠" value={query}
        onChange={e => {setQuery(e.target.value); setPage(0);}} placeholder="搜索名称或角色包"/></label>
      <button title="打开形象目录" disabled={!native || busy} onClick={() => void change('folder')}><NavIcon name="Folder"/>形象目录</button>
      <button className="reload-pets" title="重新扫描" aria-label="重新扫描" disabled={!native || scanning || busy}
        onClick={() => rescan(v => v + 1)}><NavIcon name="Refresh"/></button>
    </div>
    {groups.length > 0 && category !== 'builtin' && <div className="library-groups" role="group" aria-label="按来源筛选">
      <button aria-pressed={!group} onClick={() => {setGroup('');setPage(0);}}>全部来源</button>
      {groups.map(g => <button aria-pressed={group === g} key={g} onClick={() => {setGroup(g);setPage(0);}}>{g}</button>)}
    </div>}
    {!native && <p className="notice">当前为网页预览。请在桌面应用中切换形象和管理本地角色包。</p>}
    {scanning && <p role="status">正在扫描本地角色包…</p>}
    {(error || scanError || saveError) && <p role="alert" className="form-error">{error || scanError || saveError}</p>}
    {scan.errors.length>0 && <details className="library-errors"><summary>{scan.errors.length} 个角色包无法加载</summary>
      {scan.errors.map(e => <p key={e.id}>{e.id} · {e.reason}</p>)}</details>}
    {status && !status.visible && <div className="inline-cta">桌宠已隐藏，换上新形象后仍会保持隐藏。
      <button onClick={() => void change('visible', true)} disabled={busy}>显示桌宠</button></div>}
    <div className="pet-grid">
      {slice.map(entry => <article className="library-tile" key={entry.id} data-active={entry.id === active} title={entry.local?.id}>
        <button className="view-pet" aria-label={'预览 ' + entry.name} onClick={() => setPreview(entry)}>
          <Portrait entry={entry}/></button>
        <button className="like-pet" aria-label={'收藏 ' + entry.name} aria-pressed={saved.includes(entry.id)} title={saved.includes(entry.id)?'取消收藏':'收藏'}
          onClick={() => favorite(entry.id)}><NavIcon name="Heart"/></button>
        <div className="pet-caption"><div><h2 title={entry.name}>{entry.name}</h2><small>{entry.description}</small></div>
          {wearButton(entry)}</div>
      </article>)}
    </div>
    {!slice.length && !scanning && <div className="empty">
      <h2>{term || group ? '没有匹配的桌宠' : category === 'saved' ? '还没有收藏' : '还没有本地角色包'}</h2>
      <p>{term || group ? '试试其他关键词或来源。' : category === 'saved' ? '点击卡片上的爱心即可加入收藏。' : '把含有 pack.json 和待机帧的文件夹放入形象目录，再点重新扫描。'}</p>
      <button onClick={() => {setCategory('all');setQuery('');setGroup('');setPage(0);}}>查看全部</button>
    </div>}
    {maxPage>0 && <div className="pet-pages"><button disabled={shownPage===0} onClick={() => turn(shownPage-1)}>上一页</button>
      <span>{shownPage+1} / {maxPage+1}</span><button disabled={shownPage===maxPage} onClick={() => turn(shownPage+1)}>下一页</button></div>}
    <div className="library-footer">
      <span role="status">{status && '当前桌宠 · ' + status.look.name}</span>
      <button className="ghost" onClick={settings}>桌宠设置 ›</button>
    </div>
    <dialog className="pet-detail" ref={dialog} aria-labelledby="pet-detail-name" onClose={() => setPreview(null)}
      onClick={e => {if (e.target===dialog.current) dialog.current.close();}}>
      {preview && <Detail key={preview.id} entry={preview} wear={wearButton(preview)} still={!!status?.options.still}
        close={() => dialog.current?.close()} error={error}/>}
    </dialog>
  </div>;
}
