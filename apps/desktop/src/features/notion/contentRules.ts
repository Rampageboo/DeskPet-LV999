import type { Mutation, MutationOp } from '../../../../../packages/contracts/src/content.js';
import type { Snapshot, ProjectRoute } from '../../../../../packages/contracts/src/index.js';
import type { Destination } from '../../console/pages.js';

export type Selection = { workspaceId: string; route?: { key: string; revision: number; rootId: string } };
export function routeSelection(route: ProjectRoute): Selection {
  return {workspaceId: route.workspace_id, route:{key:route.project_key, revision:route.revision, rootId:route.root_page.id}};
}
export function selectTarget(data: Snapshot, destination?: Destination): Selection {
  if (!destination) return {workspaceId: data.workspaces.length===1 ? data.workspaces[0].id : ''};
  if (!destination.projectKey) return {workspaceId:destination.workspaceId};
  return {workspaceId:destination.workspaceId, route:{
    key:destination.projectKey, revision:destination.revision ?? -1, rootId:destination.page?.id ?? '',
  }};
}
export function exactTarget(data: Snapshot, selection: Selection): Mutation['target'] | null {
  if (!selection.workspaceId || !data.workspaces.some(w=>w.id===selection.workspaceId)) return null;
  const saved=selection.route;
  if (!saved) return {workspace_id:selection.workspaceId};
  const route=data.projects.find(p=>p.project_key===saved.key);
  if(!route || route.workspace_id!==selection.workspaceId || route.revision!==saved.revision || route.root_page.id!==saved.rootId) return null;
  return { project_key:saved.key, route_revision:saved.revision };
}
export const operationName: Record<MutationOp['kind'],string> = {
  create_page:'新建子页面', update_page:'更新页面', append_blocks:'追加正文', update_block:'修改内容块',
  delete_block:'移除内容块', trash_page:'移入回收站', restore_page:'恢复页面', create_database:'新建数据库',
  create_data_source:'新建数据源', update_data_source:'修改数据源结构', create_record:'新增记录',
  update_record:'更新记录', create_view:'新建视图', upload_file:'上传附件',
};
export const operationState: Record<string,string> = {
  APPLIED:'回读已验证', PENDING:'处理中', RUNNING:'处理中', IN_PROGRESS:'处理中',
  FAILED:'写入失败', UNVERIFIED:'待回读', UNKNOWN:'结果未知', FAILED_REVIEWED:'失败已核对',
};
type TextPart = { plain_text?:string; text?:{content?:string} };
export const plain = (parts:TextPart[] = []) => parts.map(p=>p.plain_text ?? p.text?.content ?? '').join('');
export function rich(value:string) {
  const result=[];
  for(let start=0;start<value.length;) {
    let end=Math.min(start+2000,value.length);
    if(end<value.length && /[\uD800-\uDBFF]/.test(value[end-1]) && /[\uDC00-\uDFFF]/.test(value[end])) end--;
    result.push({type:'text',text:{content:value.slice(start,end)}});
    start=end;
  }
  return result;
}
export const paragraphs = (value:string) => value.split('\n').map(line=>({object:'block',type:'paragraph',paragraph:{rich_text:rich(line)}}));
export function documentTitle(page: {properties?: Record<string,{type:string;title?:TextPart[]}>}) {
  return plain(Object.values(page.properties??{}).find(p=>p.type==='title')?.title);
}
export function editable(properties:Record<string,any> = {}) {
  return Object.fromEntries(Object.entries(properties).flatMap(([key,p])=>{
    const kind=p.type;
    if(!['title','rich_text','number','checkbox','url','email','phone_number','date','select','multi_select','status','relation','people'].includes(kind))return [];
    let value=p[kind];
    if(['title','rich_text'].includes(kind))value=rich(plain(value));
    if(['select','status'].includes(kind))value=value?{name:value.name}:null;
    if(kind==='multi_select')value=(value??[]).map((item:{name:string})=>({name:item.name}));
    if(['relation','people'].includes(kind))value=(value??[]).map((item:{id:string})=>({id:item.id}));
    return [[key,{[kind]:value}]];
  }));
}
// Only send properties the user changed. Unedited formatted fields and
// partially returned relations must never be resubmitted as plain text.
export function changedFields(initial:Record<string,unknown>, raw:string) {
  const value:Extract<MutationOp,{kind:'update_record'}>['properties']=JSON.parse(raw);
  if (!value || Array.isArray(value) || typeof value!=='object') throw Error('object required');
  return Object.fromEntries(Object.entries(value).filter(([key,field])=>JSON.stringify(initial[key])!==JSON.stringify(field)));
}

export type SourceColumn = {name:string; kind:string; options:string[]};
export type FieldValues = Record<string, string | string[] | boolean>;
export const columnNames:Record<string,string>={
  title:'标题', rich_text:'文本', number:'数值', checkbox:'复选框', select:'单选', status:'状态',
  multi_select:'多选', date:'日期', url:'网址', email:'电子邮件', phone_number:'电话',
};
export function sourceColumns(properties:Record<string,any>):SourceColumn[] {
  return Object.entries(properties??{}).map(([name,spec])=>({
    name, kind:String(spec?.type??''), options:Array.isArray(spec?.[spec.type]?.options)
      ?spec[spec.type].options.flatMap((o:{name?:string})=>typeof o.name==='string'?[o.name]:[]):[],
  })).sort((a,b)=>Number(b.kind==='title')-Number(a.kind==='title'));
}
export function recordProperties(columns:SourceColumn[], draft:FieldValues, extra:string) {
  if(Object.keys(draft).some(name=>!columns.some(c=>c.name===name && Object.hasOwn(columnNames,c.kind)))) {
    throw Error('字段结构已改变，请核对当前数据源。');
  }
  const properties=JSON.parse(extra);
  if(!properties || typeof properties!=='object' || Array.isArray(properties))throw Error('请填写 JSON 对象。');
  const entries=Object.entries(properties);
  for(const {name,kind,options} of columns){
    if(!Object.hasOwn(draft,name) || !Object.hasOwn(columnNames,kind))continue;
    const value=draft[name];
    if(value==='' || (Array.isArray(value)&&!value.length))continue;
    if((kind==='checkbox')!==(typeof value==='boolean') || (kind==='multi_select')!==Array.isArray(value))
      throw Error(name+' 的字段类型已变化，请核对数据源。');
    if(Object.hasOwn(properties,name))throw Error(name+' 已在表单填写，请移除重复的 JSON 属性。');
    let field:unknown=value;
    if(kind==='title'||kind==='rich_text')field=rich(String(value));
    if(kind==='number'){
      if(!Number.isFinite(Number(value)))throw Error(name+' 需要有效的数值。');
      field=Number(value);
    }
    if(kind==='date')field={start:value};
    if(kind==='select'||kind==='status'||kind==='multi_select'){
      const list=Array.isArray(value)?value:[String(value)];
      if(list.some(item=>!options.includes(item)))throw Error(name+' 的可选值已变化，请重新选择。');
      field=kind==='multi_select'?list.map(name=>({name})):{name:value};
    }
    entries.push([name,{[kind]:field}]);
  }
  return Object.fromEntries(entries);
}
