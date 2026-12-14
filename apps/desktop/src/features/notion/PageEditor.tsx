import { useEffect, useRef, useState } from 'react';
import type {MutationOp, MutationResult} from '../../../../../packages/contracts/src/content.js';
import {readContent} from '../../ipc/backend.js';
import {plain,rich,paragraphs,editable,changedFields,documentTitle} from './contentRules.js';
import {dateTime,problem} from './labels.js';
import type {Write} from './Writes.js';

type Block = {id:string;type:string;last_edited_time?:string;children?:{results:Block[]};[key:string]:any};
type Page = {id:string; in_trash?:boolean; last_edited_time?:string; parent?:{type?:string}; properties:Record<string,any>};
type Doc = {page:Page;blocks:{results:Block[];has_more?:boolean;next_cursor?:string|null};warnings?:string[]};
type Mode='read'|'append'|'child'|'title'|'properties'|'database'|'attachment'|'block';
const modes:Record<Exclude<Mode,'block'>,string>={read:'阅读',append:'追加正文',child:'新建子页面',title:'修改标题',
  properties:'编辑属性',database:'新建数据库',attachment:'上传附件'};
const schemaDefault=JSON.stringify({Name:{title:{}},Notes:{rich_text:{}}},null,2);
const kinds:Record<string,string>={paragraph:'段落',heading_1:'一级标题',heading_2:'二级标题',heading_3:'三级标题',bulleted_list_item:'项目符号',
  numbered_list_item:'编号列表',child_page:'子页面',child_database:'子数据库',to_do:'待办',quote:'引用',code:'代码',image:'图片',toggle:'折叠块',unsupported:'不支持的内容块'};

type Props={workspace:string; pageId:string; writable:boolean; write:Write; leave:(action:()=>void)=>void; back:()=>void; open:(id:string)=>void};
export function PageEditor({workspace,pageId,writable,write,leave,back,open}:Props) {
  const [doc,setDoc]=useState<Doc>();
  const [issue,setIssue]=useState('');
  const [loading,setLoading]=useState(false);
  const [revision,refresh]=useState(0);
  const [mode,setMode]=useState<Mode>('read');
  const [block,setBlock]=useState<Block>();
  const ticket=useRef(0);
  useEffect(()=>{
    const version=++ticket.current;
    setDoc(undefined);setLoading(true);setIssue('');setMode('read');setBlock(undefined);
    void readContent({workspace_id:workspace,resource_id:pageId,kind:'page_tree',max_depth:1}).then(r=>{
      if(version!==ticket.current)return;
      if(!r.ok) setIssue(problem(r));
      else if(r.data?.page?.id!==pageId || !Array.isArray(r.data?.blocks?.results)) setIssue('返回的页面与目标不一致，请重新读取。');
      else setDoc(r.data);
    }).catch(()=>{if(version===ticket.current)setIssue('读取失败，请重新加载页面。');})
      .finally(()=>{if(version===ticket.current)setLoading(false);});
    return ()=>{ticket.current++;};
  },[workspace,pageId,revision]);
  async function more(cursor:string) {
    if(loading)return;
    const v=++ticket.current;
    setLoading(true);setIssue('');
    try{
      const r=await readContent({workspace_id:workspace,resource_id:pageId,kind:'block_children',start_cursor:cursor,max_depth:0});
      if(v!==ticket.current)return;
      if(!r.ok){setIssue(problem(r));return;}
      if(r.data.next_cursor===cursor){setIssue('分页没有继续，请重新读取。');return;}
      setDoc(old=>old && ({...old,blocks:{...r.data,results:[...new Map([...old.blocks.results,...r.data.results].map(b=>[b.id,b])).values()]}}));
    }catch{if(v===ticket.current)setIssue('未能加载更多内容。');}
    finally{if(v===ticket.current)setLoading(false);}
  }
  const page=doc?.page;
  const title=page && documentTitle(page);
  const reload=()=>{setMode('read');setBlock(undefined);refresh(n=>n+1);};
  const done=(result:MutationResult)=>{if(result.kind==='create_page')open(result.id);else reload();};
  const change=(next:Mode,b?:Block)=>{if(next!==mode)leave(()=>{setBlock(b);setMode(next);});};
  const readMode=mode==='read';
  const canModify=writable && page && !page.in_trash && !!page.last_edited_time;
  function renderBlock(b:Block) {
    const body=b[b.type], hasText=Array.isArray(body?.rich_text);
    const label=hasText?plain(body.rich_text):body?.title ?? b.file?.name ?? body?.name;
    return <li key={b.id} className="n-block">
      <div className="n-row">
        <span className="n-sub">{kinds[b.type]??b.type??'未知类型'}</span>
        {canModify && b.last_edited_time && <div className="workspace-actions">
          {hasText && <button className="ghost" onClick={()=>change('block',b)}>编辑内容块</button>}
          <button className="ghost danger" onClick={()=>void write({kind:'delete_block',block_id:b.id,page_id:pageId,expected_last_edited_time:b.last_edited_time},done)}>移除内容块</button>
        </div>}
      </div>
      {label && <p>{String(label)}</p>}
      {!label && !hasText && <small className="field-hint">请在 Notion 中查看此类内容。</small>}
      {!!b.children?.results?.length && <ul className="n-blocks">{b.children.results.map(renderBlock)}</ul>}
    </li>;
  }
  return <section className="n-card n-reader">
    <div className="n-row">
      <div><h2>{title || (page?'无标题页面':'读取页面')}</h2><code>{pageId}</code></div>
      <div className="workspace-actions"><button onClick={()=>leave(back)}>返回页面列表</button>
        <button disabled={loading} onClick={()=>leave(reload)}>重新读取</button></div>
    </div>
    {issue && <p role="alert" className="form-error">{issue}</p>}
    {loading && <p role="status">正在读取页面…</p>}
    {page && doc && <>
      <div className="n-row n-item"><p className="n-sub">上次编辑 {dateTime(page.last_edited_time)} · {page.in_trash?'已在回收站':page.parent?.type==='data_source_id'?'数据库记录':'页面'}</p>
        {canModify && <label className="n-inline">页面操作
          <select value={mode} onChange={e=>change(e.target.value as Mode)}>
            {Object.entries(modes).map(([id,label])=><option key={id} value={id}>{label}</option>)}
            {mode==='block' && <option value="block">编辑内容块</option>}
          </select></label>}
      </div>
      {page.in_trash && writable && <button disabled={!page.last_edited_time} onClick={()=>void write({kind:'restore_page',page_id:pageId,expected_last_edited_time:page.last_edited_time},done)}>恢复页面</button>}
      {readMode ? <>
        {!doc.blocks.results.length && !loading && !page.in_trash && <p>此页暂无正文。</p>}
        <ul className="n-blocks">{doc.blocks.results.map(renderBlock)}</ul>
        {doc.blocks.next_cursor && <button disabled={loading} onClick={()=>void more(doc.blocks.next_cursor!)}>加载更多内容块</button>}
        {doc.warnings?.length ? <details className="n-details"><summary>部分内容需要在 Notion 核对</summary>
          {[...new Set(doc.warnings)].map(w=><p key={w}>{w}</p>)}</details>:null}
        {canModify && <details className="n-details"><summary>回收站</summary>
          <p>移除整个页面前会再次核对目标和版本。</p>
          <button className="danger" onClick={()=>void write({kind:'trash_page',page_id:pageId,expected_last_edited_time:page.last_edited_time},done)}>将此页移入回收站</button></details>}
      </> : <Editor key={mode} mode={mode} page={page} block={block} writable={!!canModify} write={write} done={done} cancel={()=>change('read')}/>}
    </>}
  </section>;
}

function Editor({mode,page,block,writable,write,done,cancel}:{mode:Exclude<Mode,'read'>;page:Page;block?:Block;
  writable:boolean;write:Write;done:(r:MutationResult)=>void;cancel:()=>void}) {
  const props=editable(page.properties);
  const initialTitle=mode==='title'?documentTitle(page):'';
  const initial=mode==='properties'?JSON.stringify(props,null,2):mode==='database'?schemaDefault:mode==='block' && block?plain(block[block.type]?.rich_text):'';
  const [name,setName]=useState(initialTitle);
  const [body,setBody]=useState(initial);
  const [error,setError]=useState('');
  const [file,setFile]=useState<File>();
  const [reading,setReading]=useState(false);
  const fileGeneration=useRef(0);
  useEffect(()=>()=>{fileGeneration.current++;},[writable, file]);
  const dirty=body!==initial || name!==initialTitle || !!file;
  const label=mode==='block'?'保存内容块':modes[mode];
  async function submit(){
    if(!writable || !dirty || reading)return;
    const base={page_id:page.id,expected_last_edited_time:page.last_edited_time!};
    setError('');
    try{
      let op:MutationOp;
      switch(mode){
        case 'child': op={kind:'create_page',parent_page_id:page.id,title:name,text:body};break;
        case 'append': op={kind:'append_blocks',...base,blocks:paragraphs(body)};break;
        case 'title': op={kind:'update_page',...base,title:name};break;
        case 'properties': {
          const properties=changedFields(props,body);
          if(!Object.keys(properties).length){setError('没有检测到属性变更。');return;}
          op={kind:page.parent?.type==='data_source_id'?'update_record':'update_page',...base,properties};break;
        }
        case 'database': op={kind:'create_database',parent_page_id:page.id,title:name,properties:JSON.parse(body)};break;
        case 'block':
          if(!block)return;
          op={kind:'update_block',page_id:page.id,block_id:block.id,expected_last_edited_time:block.last_edited_time!,
            body:{[block.type]:{...block[block.type],rich_text:rich(body)}}};break;
        case 'attachment': {
          if(!file || !file.size || file.size>2*1024*1024){setError('请选择不超过 2 MiB 的非空文件。');return;}
          setReading(true);
          const guard=++fileGeneration.current;
          const bytes=new Uint8Array(await file.arrayBuffer());
          if(guard!==fileGeneration.current)return;
          let binary='';
          for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
          const content_type=(['text/plain','image/png','image/jpeg','application/pdf'] as const).find(t=>t===file.type)??'application/octet-stream';
          op={kind:'upload_file',...base,filename:file.name,content_type,base64:btoa(binary)};break;
        }
      }
      await write(op,done);
    }catch{setError(mode==='attachment'?'文件读取失败，请重新选择。':'请输入有效的 JSON 对象。');}
    finally{setReading(false);}
  }
  const needsTitle=['child','title','database'].includes(mode);
  return <div data-notion-dirty={dirty} data-preserve={reading} className="n-editor">
    <h3>{label}</h3>
    {needsTitle && <label className="form-field">{mode==='database'?'数据库名称':mode==='child'?'子页面标题':'页面标题'}
      <input value={name} onChange={e=>setName(e.target.value)} maxLength={1000}/></label>}
    {mode==='attachment' ? <label className="form-field">选择附件（最大 2 MiB）
      <input type="file" disabled={reading} onChange={e=>setFile(e.target.files?.[0])}/></label> : mode!=='title' &&
      <label className="form-field">{mode==='properties'?'页面属性 JSON':mode==='database'?'初始结构 JSON':mode==='child'?'子页面正文':'正文'}
        <textarea value={body} rows={7} maxLength={mode==='database'||mode==='properties'?64000:16000} onChange={e=>setBody(e.target.value)}/></label>}
    {mode==='block' && <p className="n-sub">保存纯文本会替换此内容块的富文本格式。</p>}
    {mode==='properties' && <p className="n-sub">只提交有变化的属性。修改富文本字段会替换该字段的格式。</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className="workspace-actions">
      <button className="primary" disabled={!writable||!dirty||reading||(needsTitle&&!name.trim())||(mode==='append'&&!body.trim())} onClick={()=>void submit()}>{label}</button>
      <button disabled={reading} onClick={cancel}>取消</button>
    </div>
  </div>;
}
