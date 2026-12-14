import type { ClientPermissions, Snapshot } from '../../../../../packages/contracts/src/index.js';
import type { MessageBoard } from '../../../../../packages/contracts/src/boards.js';

export const emptyPermissions = (): ClientPermissions => ({
  boards_only:false, board_project_keys:[], read_workspace_ids:[], write_workspace_ids:[],
});
export function currentBoards(data: Snapshot, boards: MessageBoard[]) {
  const projects = new Map(data.projects.map(p=>[p.project_key,p]));
  return boards.filter(b=>{
    const p=projects.get(b.project_key);
    return p && p.revision===b.route_revision && p.root_page.id===b.root_page_id && p.workspace_id===b.workspace_id;
  });
}
export function validPermissions(scope: ClientPermissions, data:Snapshot, keys?:Set<string>): ClientPermissions {
  const workspaces=new Map(data.workspaces.map(w=>[w.id,w]));
  const reads=scope.read_workspace_ids.filter(id=>workspaces.has(id));
  return {
    boards_only:scope.boards_only,
    board_project_keys:scope.board_project_keys.filter(key=>keys?.has(key)??true),
    read_workspace_ids:reads,
    write_workspace_ids:scope.write_workspace_ids.filter(id=>{
      const w=workspaces.get(id);
      return !!w?.write_enabled && w.access_role!=='source' && reads.includes(id);
    }),
  };
}
export function effective(scope: ClientPermissions): ClientPermissions {
  return scope.boards_only ? {...emptyPermissions(),boards_only:true,board_project_keys:scope.board_project_keys} : scope;
}
export function scopeKey(value: ClientPermissions) {
  const p=effective(value);
  return JSON.stringify([p.boards_only,[...p.read_workspace_ids].sort(),[...p.write_workspace_ids].sort(),[...p.board_project_keys].sort()]);
}
export function toggleGrant(array:string[],id:string) {
  return array.includes(id)?array.filter(v=>v!==id):array.concat(id);
}
