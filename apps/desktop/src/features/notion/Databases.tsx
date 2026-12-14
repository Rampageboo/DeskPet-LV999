import { useEffect, useRef, useState } from 'react';
import { ContentOperation } from '../../../../../packages/contracts/src/content.js';
import { readContent } from '../../ipc/backend.js';
import { columnNames, documentTitle, plain, recordProperties, sourceColumns, type FieldValues, type SourceColumn } from './contentRules.js';
import { dateTime, problem } from './labels.js';
import type { Write } from './Writes.js';

type Source = {id:string;title?:{plain_text?:string}[]};
type View = 'data_source' | 'query' | 'views';
type Props = {workspace:string;writable:boolean;write:Write;open:(id:string)=>void;leave:(action:()=>void)=>void};
export function Databases({workspace,writable,write,open,leave}:Props) {
  const [sources,setSources]=useState<Source[]>([]);
  const [cursor,setCursor]=useState<string|null>(null);
  const [selected,setSelected]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const epoch=useRef(0);
  const seen=useRef(new Set<string>());
  async function load(next?:string) {
    const version=++epoch.current;
    setError('');setBusy(true);
    if(!next){seen.current.clear();setCursor(null);setSources([]);setSelected('');}
    try {
      const r=await readContent({workspace_id:workspace,kind:'databases',max_depth:0,start_cursor:next});
      if(version!==epoch.current)return;
      if(!r.ok){setError(problem(r));return;}
      const items:Source[]=r.data.results??[];
      setSources(old=>[...new Map([...(next?old:[]),...items].map(item=>[item.id,item])).values()]);
      const after=r.data.next_cursor;
      if(after && seen.current.has(after)){setCursor(null);setError('数据源分页未继续，请重新读取。');return;}
      if(after)seen.current.add(after);
      setCursor(after??null);
    }catch{if(version===epoch.current)setError('暂时无法读取数据源。');}
    finally{if(version===epoch.current)setBusy(false);}
  }
  useEffect(()=>{void load();return()=>{epoch.current++;};},[workspace]);
  return <section className="n-card">
    <div className="n-row"><h2>共享数据源</h2><button disabled={busy} onClick={()=>leave(()=>void load())}>刷新数据源</button></div>
    <p className="n-sub">要新建数据库，请先在「页面」中打开父页面，选择「页面操作 → 新建数据库」。</p>
    {busy && <p role="status">正在读取…</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {!busy && !error && !sources.length && <p>此连接下还没有共享的数据源。</p>}
    {!!sources.length && <label className="form-field">数据源
      <select disabled={busy} value={selected} onChange={e=>{const id=e.target.value;leave(()=>setSelected(id));}}>
        <option value="">请选择数据源</option>
        {sources.map(s=><option key={s.id} value={s.id}>{plain(s.title)||'未命名'} · {s.id.slice(0,8)}</option>)}
      </select></label>}
    {cursor && <button disabled={busy} onClick={()=>void load(cursor)}>加载更多数据源</button>}
    {selected && <SourceContent key={selected} workspace={workspace} source={selected} writable={writable} write={write} open={open} leave={leave}/>}
    <Advanced key={'advanced-'+selected} writable={writable} write={write} source={selected}/>
  </section>;
}

function SourceContent({workspace,source,writable,write,open,leave}:Props & {source:string}) {
  const [kind,setKind]=useState<View>('data_source');
  const [data,setData]=useState<any>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [schema,setSchema]=useState<SourceColumn[]>([]);
  const epoch=useRef(0);
  const seen=useRef(new Set<string>());
  async function read(view:View, cursor?:string){
    const generation=++epoch.current;
    setBusy(true);setError('');setKind(view);
    if(!cursor){setData(undefined);seen.current.clear();}
    try{
      const r=await readContent({workspace_id:workspace,resource_id:source,kind:view,max_depth:0,start_cursor:cursor});
      if(generation!==epoch.current)return;
      if(!r.ok){setError(problem(r));return;}
      if(view==='data_source')setSchema(sourceColumns(r.data.properties));
      if(r.data.next_cursor && seen.current.has(r.data.next_cursor)){
        setData((old:any)=>({...old,next_cursor:null}));setError('分页未继续，请重新查询。');return;
      }
      if(r.data.next_cursor)seen.current.add(r.data.next_cursor);
      setData((old:any)=>cursor?{...r.data,results:[...new Map([...old.results,...r.data.results].map(item=>[item.id,item])).values()]}:r.data);
    }catch{if(generation===epoch.current)setError('数据源读取失败，请重新查询。');}
    finally{if(generation===epoch.current)setBusy(false);}
  }
  useEffect(()=>{void read('data_source');return()=>{epoch.current++;};},[source,workspace]);
  return <>
    <div className="n-row n-item"><code>{source}</code>
      <div className="n-chips" role="group" aria-label="数据源视图">
        {([['data_source','字段结构'],['query','查询记录'],['views','视图']] as const).map(([key,label])=>
          <button key={key} disabled={busy} aria-pressed={kind===key} onClick={()=>void read(key)}>{label}</button>)}
      </div>
    </div>
    {busy && <p role="status">正在读取…</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {data && <>
      {kind==='data_source'?<dl className="n-schema">{schema.map(field=>
        <div className="n-inline" key={field.name}><dt>{field.name}</dt><dd>{columnNames[field.kind]??field.kind}</dd></div>)}</dl>
        : <div>{!data.results?.length && <p>没有匹配项。</p>}
          {data.results?.map((row:any)=><div className="n-row n-item" key={row.id}>
            <div><strong>{kind==='query' ? documentTitle(row)||'未命名记录' : row.name||row.type}</strong>
              <p className="n-sub">{row.last_edited_time && dateTime(row.last_edited_time)+' · '}{row.id}</p></div>
            {kind==='query' && <button onClick={()=>leave(()=>open(row.id))}>打开记录</button>}</div>)}
          {data.next_cursor && <button disabled={busy} onClick={()=>void read(kind,data.next_cursor)}>继续加载</button>}</div>}
      <details className="n-details"><summary>查看原始数据</summary><pre className="content-json">{JSON.stringify(data,null,2)}</pre></details>
    </>}
    <NewRecord columns={schema} source={source} write={write} writable={writable} busy={busy} reload={()=>void read('query')}/>
  </>;
}

function NewRecord({columns,source,write,writable,busy,reload}:{columns:SourceColumn[];source:string;write:Write;writable:boolean;busy:boolean;reload:()=>void}){
  const [draft,setDraft]=useState<FieldValues>({});
  const [extra,setExtra]=useState('{}');
  const [body,setBody]=useState('');
  const [problem,setProblem]=useState('');
  const dirty=extra!=='{}'||!!body||Object.keys(draft).length>0;
  if(!writable && !dirty)return null;
  function update(name:string,value:FieldValues[string]){
    setDraft(old=>({...old,[name]:value}));
  }
  function submit(){
    setProblem('');
    try{
      const properties=recordProperties(columns,draft,extra);
      if(!Object.keys(properties).length&&!body.trim()){setProblem('请至少填写一个字段或记录正文。');return;}
      void write({kind:'create_record',data_source_id:source,properties,text:body},()=>{
        setDraft({});setExtra('{}');setBody('');reload();
      });
    }catch(e){setProblem(e instanceof SyntaxError?'记录属性必须是有效的 JSON 对象。':String((e as Error).message));}
  }
  return <details className="n-details" data-notion-dirty={dirty}>
    <summary>新增记录</summary>
    <div className="n-record-fields">{columns.filter(c=>Object.hasOwn(columnNames,c.kind)).map(({name,kind,options})=>{
      const value=Object.hasOwn(draft,name)?draft[name]:'';
      if(kind==='checkbox')return <label className="n-inline" key={name}><input type="checkbox" checked={value===true} onChange={e=>update(name,e.target.checked)}/>{name}</label>;
      const multi=kind==='multi_select';
      return <label key={name} className="form-field">{name}
        {multi||kind==='select'||kind==='status'?<select multiple={multi} value={multi?(Array.isArray(value)?value:[]):String(value)}
          onChange={e=>update(name,multi?Array.from(e.target.selectedOptions,o=>o.value):e.target.value)}>
          {!multi && <option value="">未选择</option>}
          {options.map(o=><option key={o} value={o}>{o}</option>)}</select>:
          <input type={['number','date','email','url'].includes(kind)?kind:kind==='phone_number'?'tel':'text'}
            value={String(value)} onChange={e=>update(name,e.target.value)}/>}
      </label>;
    })}</div>
    <label className="form-field">记录正文<textarea rows={3} value={body} maxLength={16000} onChange={e=>setBody(e.target.value)}/></label>
    <details className="n-extra"><summary>其他属性（可选）</summary>
      <label className="form-field">记录属性 JSON<textarea rows={4} value={extra} onChange={e=>setExtra(e.target.value)}/></label>
    </details>
    {problem && <p role="alert" className="form-error">{problem}</p>}
    <button className="primary" disabled={!writable||busy||!dirty} onClick={submit}>在此数据源新增记录</button>
  </details>;
}
function Advanced({source,writable,write}:{source:string;writable:boolean;write:Write}){
  const sample=JSON.stringify({kind:'create_view',data_source_id:source,name:'表格',view_type:'table'},null,2);
  const [raw,setRaw]=useState<string>();
  const [error,setError]=useState(false);
  if(!writable && raw===undefined)return null;
  function preview(){
    try {
      const operation=ContentOperation.parse(JSON.parse(raw??sample));
      setError(false);
      void write(operation,()=>setRaw(undefined),true);
    }catch{setError(true);}
  }
  return <details className="n-details" data-notion-dirty={raw!==undefined && raw!==sample}>
    <summary>高级操作 · JSON</summary>
    <p>使用实际的目标 ID。预览后核对工作区、项目和资源，确认后才会写入。</p>
    <label className="form-field">操作 JSON<textarea className="content-operation" value={raw??sample} rows={8}
      spellCheck={false} onChange={e=>setRaw(e.target.value)}/></label>
    {error && <p role="alert">请检查操作类型、目标 ID 和 JSON 字段。</p>}
    <div className="workspace-actions"><button disabled={!writable} onClick={preview}>预览操作</button>
      <button onClick={()=>{setRaw(undefined);setError(false);}}>恢复示例</button></div>
  </details>;
}
