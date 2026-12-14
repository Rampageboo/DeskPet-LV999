import { Actor, ProjectKey, WorkspaceRef } from '../../../../packages/contracts/src/index.js';

/** The desktop probe and the real stdio entry point must interpret
 * restrictions identically. A missing argument cannot erase a restriction. */
export function mcpProfile(args: string[]) {
  const values = (flag:string, validate:(s:string)=>string) => {
    const selected = new Set<string>();
    for (let i=0; i<args.length; i++) {
      if(args[i]!==flag)continue;
      const raw = args[i+1];
      if (!raw || raw.startsWith('--')) throw Error('INVALID_MCP_SCOPE');
      selected.add(validate(raw));
    }
    return [...selected];
  };
  const id = (raw:string) => {
    const parsed=WorkspaceRef.safeParse({workspace_id:raw});
    if(!parsed.success) throw Error('INVALID_WORKSPACE_SCOPE');
    return parsed.data.workspace_id;
  };
  const project = (raw:string) => {
    const parsed=ProjectKey.safeParse(raw);
    if(!parsed.success) throw Error('INVALID_PROJECT_SCOPE');
    return parsed.data;
  };
  const clientIndex=args.indexOf('--client');
  const parsed=Actor.safeParse(clientIndex<0 ? undefined : args[clientIndex+1]);
  const actor=parsed.success && parsed.data!=='human' ? parsed.data : undefined;
  const reads=values('--read-workspace',id), writes=values('--write-workspace',id);
  const projects=values('--write-project',project);
  const boards=values('--board-project',project);
  const boardsOnly=args.includes('--boards-only');
  return {
    actor, writes:boardsOnly?[]:writes, projects:projects.length?projects:undefined,
    reads:boardsOnly?[]:args.includes('--read-scoped')||reads.length?reads:undefined,
    boards, boardsOnly,
  };
}
