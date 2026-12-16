// MCP surface of the local executor. Tool descriptions are written for the model: what the tool is for, what
// comes back, and what to call next.
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { APP_VERSION } from '../../../../packages/contracts/src/index.js';
import type { Executor } from './executor.js';
import { SECTIONS } from './sysinfo.js';

const machine = { machine_id: z.string().max(64).optional().describe('Target computer. Omit for this one; forwarding is not available yet.') };
const path = (what: string) => z.string().min(1).max(1000).describe(`${what}. NAME:/sub/path through a configured root (see roots_list) or an absolute Windows path.`);
const command = {
  runtime: z.enum(['powershell', 'pwsh', 'cmd', 'python', 'exe']).describe('powershell = Windows PowerShell 5.1, pwsh = PowerShell 7, python = an interpreter given in executable, exe = any other program (asks the Owner unless allowlisted).'),
  command: z.string().max(20_000).optional().describe('Script text for powershell/pwsh/cmd, or inline code for python.'),
  executable: z.string().max(1000).optional().describe('Program for python/exe, e.g. PYTHON:/python.exe or a venv python path.'),
  args: z.array(z.string().max(4000)).max(100).optional().describe('Arguments for python/exe, passed as-is without shell parsing.'),
  cwd: z.string().max(1000).optional().describe('Working directory; a root path or absolute path.'),
  env: z.record(z.string().max(100), z.string().max(4000)).optional().describe('Extra environment variables.'),
};
const jobId = z.string().regex(/^job_[a-z0-9]+$/).describe('A job id returned by this server.');

export function createExecutorMcp(executor: Executor) {
  const server = new McpServer({ name: 'deskpet-executor', version: APP_VERSION });
  const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    isError: typeof value === 'object' && value !== null && 'ok' in value && value.ok === false && (value as any).status !== 'waiting_approval' });
  const tool = (name: string, description: string, shape: z.ZodRawShape, mutating: boolean, handler: (input: any) => Promise<any>) =>
    server.registerTool(name, { description, inputSchema: z.object({ ...machine, ...shape }).strict(), annotations: { readOnlyHint: !mutating } },
      async input => text(await executor.call(name, input, mutating, () => handler(input))));

  tool('run', 'Run a short command on this Windows computer and wait for it (default 30 s, at most 110 s). Returns exit code and the tail of stdout/stderr as UTF-8; read more with job_tail using the returned job_id. For anything longer use job_start. status "waiting_approval" means a dialog is open on the computer: poll approval_status, do not retry.',
    { ...command, timeout_ms: z.number().int().min(1000).max(110_000).optional(), max_output_bytes: z.number().int().min(256).max(131_072).optional(),
      keep_running: z.boolean().optional().describe('At the timeout, leave the process running as a job instead of stopping it.') }, true, input => executor.run(input));
  tool('job_start', 'Start a background job that keeps running after this conversation ends. Returns a job_id immediately. Training, installs and long scripts belong here.',
    { ...command, name: z.string().max(120).optional().describe('Label shown in job_list and on the pet.'), timeout_ms: z.number().int().min(1000).optional().describe('Stop the job after this long. Omit for no limit.') },
    true, input => executor.jobStart(input));
  tool('job_status', 'State, elapsed time, exit code, progress and the latest output of one job. progress is null when it is unknown; it is never estimated.',
    { job_id: jobId }, false, input => executor.jobStatus(input.job_id));
  tool('job_tail', 'Read job output by byte offset. Without offset it returns the last bytes; pass next_offset from the previous call to continue without gaps or repeats.',
    { job_id: jobId, stream: z.enum(['stdout', 'stderr']).default('stdout'), offset: z.number().int().min(0).optional(), max_bytes: z.number().int().min(256).max(131_072).optional() },
    false, input => executor.jobTail(input.job_id, input.stream, input.offset, input.max_bytes));
  tool('job_stop', 'Stop a job started through this server and its child processes. Other programs on the computer cannot be stopped.',
    { job_id: jobId }, true, input => executor.jobStop(input.job_id));
  tool('job_list', 'Jobs on this computer, newest first, including ones started in earlier conversations.',
    { status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled', 'timeout', 'interrupted']).optional(), name: z.string().max(120).optional(), limit: z.number().int().min(1).max(200).optional() },
    false, input => executor.jobList(input));

  tool('fs_copy', 'Copy or move a file or folder as a background job with byte progress; use it for multi-GB models instead of transferring them through the conversation. A move across drives verifies the copy before removing the source. Replacing an existing destination asks the Owner.',
    { source: path('What to copy'), destination: path('Full destination path (not the parent folder)'), move: z.boolean().optional(), overwrite: z.boolean().optional(),
      verify: z.boolean().optional().describe('Compare SHA-256 of source and copy afterwards.') }, true, input => executor.fsCopy(input));
  tool('fs_delete', 'Delete a file or folder. A file on a local disk goes to the Recycle Bin at once. Folders, permanent deletion and network shares (no Recycle Bin) open a confirmation dialog on the computer and return waiting_approval.',
    { path: path('What to delete'), permanent: z.boolean().optional().describe('Skip the Recycle Bin. Always asks the Owner.') }, true, input => executor.fsDelete(input));
  tool('fs_hash', 'SHA-256 of a file. Files over 1 GB are hashed as a job; read the result from job_status progress.sha256.',
    { path: path('File to hash') }, false, input => executor.fsHash(input));
  tool('fs_find', 'Find files by glob pattern under a folder, with size and modified time. Stops at the limit or after 20 s and says so.',
    { base: path('Folder to search'), pattern: z.string().min(1).max(300).describe('Glob relative to base, e.g. **/*.safetensors'), limit: z.number().int().min(1).max(1000).optional() },
    false, input => executor.fsFind(input));
  tool('roots_list', 'Logical folders configured on this computer (for example MODELS, PROJECTS), where each points, whether it is reachable and its free space. Call this first when a path fails.',
    {}, false, () => executor.rootsList());

  tool('http_local', 'Call an HTTP service that only listens on this computer (ComfyUI on 127.0.0.1:8188, a local backend). GET, POST JSON, multipart file upload, or save the response to a file with save_to. Other hosts and redirects are refused.',
    { url: z.string().max(2000).describe('http://127.0.0.1:PORT/path or http://localhost:PORT/path'), method: z.enum(['GET', 'POST']).optional(), json: z.unknown().optional().describe('JSON body for POST.'),
      upload: z.object({ path: path('File to upload'), field: z.string().max(100).optional().describe('Form field name, default "file".'), fields: z.record(z.string().max(100), z.string().max(4000)).optional() }).strict().optional(),
      save_to: z.string().max(1000).optional().describe('Write the response body to this path instead of returning it (images, archives).'), overwrite: z.boolean().optional(),
      timeout_ms: z.number().int().min(1000).max(110_000).optional(), max_bytes: z.number().int().min(256).max(262_144).optional() }, true, input => executor.httpLocal(input));
  tool('download', 'Download a file over this computer\'s own network connection as a background job: resumes after interruption, checks sha256 when given, writes to a .part file until complete. Give url, or huggingface {repo, filename}. The Hugging Face token stays on the computer and is never returned.',
    { url: z.string().max(2000).optional(), huggingface: z.object({ repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/), filename: z.string().min(1).max(500), revision: z.string().max(100).optional(),
        use_token: z.boolean().optional().describe('Send the token stored on this computer (gated or private repos).') }).strict().optional(),
      destination: path('File path, or an existing folder to keep the original name'), overwrite: z.boolean().optional(), sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional() },
    true, input => { if (!input.url === !input.huggingface) throw new Error('Pass exactly one of url or huggingface.'); return executor.download(input); });

  tool('sysinfo', 'Live state of this computer. Default sections: gpu (model, VRAM, temperature, load), cpu, memory, disks (free space, network drive mappings). Ask explicitly for processes (filter with process_name), ports (listening ports and their process) or python (interpreters found). A value that cannot be read is null with a reason.',
    { sections: z.array(z.enum(SECTIONS as [string, ...string[]])).max(7).optional(), process_name: z.string().max(100).optional(), port: z.number().int().min(1).max(65535).optional() },
    false, input => executor.sysinfo(input));
  tool('approval_status', 'Result of a request that returned waiting_approval: still waiting, denied, expired, or approved with the outcome of the original request (and its job_id when it started a job).',
    { approval_id: z.string().regex(/^approval_[a-z0-9]+$/) }, false, async input => executor.approvalStatus(input.approval_id));
  return server;
}
