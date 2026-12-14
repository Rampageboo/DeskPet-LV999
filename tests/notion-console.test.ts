import { describe, expect, it } from 'vitest';
import {randomUUID} from 'node:crypto';
import type {ProjectRoute, Snapshot, WorkspaceView} from '../packages/contracts/src/index.js';
import {changedFields, exactTarget, recordProperties, rich, routeSelection, selectTarget, sourceColumns} from '../apps/desktop/src/features/notion/contentRules.js';
import {currentBoards,effective,scopeKey,validPermissions} from '../apps/desktop/src/features/notion/clientPermissions.js';
import {mcpProfile} from '../apps/server/src/mcp/profile.js';
import {needsApproval} from '../packages/contracts/src/content.js';

const a=randomUUID(), b=randomUUID(), root=randomUUID();
const route={workspace_id:a,project_key:'ART',name:'Artwork',revision:2,root_page:{workspace_id:a,id:root}} as ProjectRoute;
const data={workspaces:[{id:a,write_enabled:true},{id:b,access_role:'source',write_enabled:true}] as WorkspaceView[],projects:[route]} as Snapshot;

describe('Notion destinations',()=>{
  it('does not guess the first of several workspaces and respects explicit navigation',()=>{
    expect(selectTarget(data).workspaceId).toBe('');
    expect(exactTarget(data,{workspaceId:b})).toEqual({workspace_id:b});
    expect(exactTarget(data,{workspaceId:randomUUID()})).toBeNull();
    expect(exactTarget(data,selectTarget(data,{workspaceId:a,page:route.root_page,projectKey:'ART',revision:2})))
      .toEqual({project_key:'ART',route_revision:2});
  });
  it('never falls back to a broad workspace after a route changes or disappears',()=>{
    const selected=routeSelection(route);
    for(const change of [{revision:3},{workspace_id:b},{root_page:{...route.root_page,id:randomUUID()}}]){
      expect(exactTarget({...data,projects:[{...route,...change}]},selected)).toBeNull();
    }
    expect(exactTarget({...data,projects:[]},selected)).toBeNull();
    expect(exactTarget(data,selectTarget(data,{workspaceId:a,projectKey:'ART'}))).toBeNull();
  });
  it('sends only changed properties and keeps surrogate pairs intact',()=>{
    const fields={Title:{title:[{type:'text',text:{content:'keep'}}]},Done:{checkbox:false}};
    expect(changedFields(fields,JSON.stringify({...fields,Done:{checkbox:true}}))).toEqual({Done:{checkbox:true}});
    expect(changedFields(fields,JSON.stringify(fields))).toEqual({});
    expect(()=>changedFields(fields,'[]')).toThrow();
    const value='a'.repeat(1999)+'🐾';
    expect(rich(value).map(part=>part.text.content)).toEqual(['a'.repeat(1999),'🐾']);
  });
  it('requires exact approvals for trash, restore, block deletion and schema edits',()=>{
    expect((['trash_page','restore_page','delete_block','update_data_source'] as const).every(needsApproval)).toBe(true);
    expect(needsApproval('append_blocks')).toBe(false);
  });
  it('builds record properties from the selected schema without dropping zero or false',()=>{
    const columns=sourceColumns({Done:{type:'checkbox'},Title:{type:'title'},Score:{type:'number'},
      Stage:{type:'select',select:{options:[{name:'New'}]}},Tags:{type:'multi_select',multi_select:{options:[{name:'UI'}]}},Due:{type:'date'}});
    expect(columns[0].name).toBe('Title');
    expect(recordProperties(columns,{Title:'Test',Score:'0',Done:false,Stage:'New',Tags:['UI'],Due:'2026-12-14'},'{}'))
      .toEqual({Title:{title:rich('Test')},Score:{number:0},Done:{checkbox:false},Stage:{select:{name:'New'}},
        Tags:{multi_select:[{name:'UI'}]},Due:{date:{start:'2026-12-14'}}});
    expect(()=>recordProperties(columns,{Stage:'Missing'},'{}')).toThrow();
    expect(()=>recordProperties(columns,{Title:'A'},'{"Title":{"title":[]}}')).toThrow();
    expect(()=>recordProperties(columns,{Score:'bad'},'{}')).toThrow();
  });
});

describe('MCP profiles',()=>{
  const selection={read_workspace_ids:[a,b],write_workspace_ids:[a,b],board_project_keys:['ART'],boards_only:false};
  it('drops source writes, missing boards and writes whose read permission was removed',()=>{
    expect(validPermissions(selection,data,new Set())).toMatchObject({write_workspace_ids:[a],board_project_keys:[]});
    expect(validPermissions({...selection,read_workspace_ids:[]},data).write_workspace_ids).toEqual([]);
    expect(effective({...selection,boards_only:true})).toEqual({boards_only:true,board_project_keys:['ART'],write_workspace_ids:[],read_workspace_ids:[]});
    expect(scopeKey(selection)).toBe(scopeKey({...selection,read_workspace_ids:[b,a]}));
    expect(scopeKey(selection)).not.toBe(scopeKey({...selection,write_workspace_ids:[]}));
  });
  it('checks workspace, revision and root before offering board access',()=>{
    const board={project_key:'ART',workspace_id:a,root_page_id:root,route_revision:2,page_id:randomUUID(),url:null,enabled:true};
    expect(currentBoards(data,[board,{...board,route_revision:1},{...board,workspace_id:b},{...board,root_page_id:a}])).toEqual([board]);
  });
  it('keeps explicitly empty reads distinct from legacy test-only profiles and rejects broken restrictions',()=>{
    expect(mcpProfile([]).reads).toBeUndefined();
    expect(mcpProfile(['--read-scoped']).reads).toEqual([]);
    expect(mcpProfile(['--client','codex','--read-workspace',a,'--board-project','art','--boards-only']).reads).toEqual([]);
    expect(mcpProfile(['--client','codex','--board-project','art']).boards).toEqual(['ART']);
    for(const flag of ['--read-workspace','--write-workspace','--write-project','--board-project']){
      expect(()=>mcpProfile([flag])).toThrow();
      expect(()=>mcpProfile([flag,'--client','codex'])).toThrow();
    }
  });
});
