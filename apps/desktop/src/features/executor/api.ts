import { invoke } from '@tauri-apps/api/core';

// Mirrors apps/server/src/executor (the `executor` command-line mode).
export interface JobView {
  job_id: string; name: string; kind: 'process' | 'copy' | 'download' | 'hash';
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timeout' | 'interrupted';
  created: string; elapsed_seconds: number; exit_code: number | null; error: string | null;
  progress: { done_bytes?: number; total_bytes?: number | null; bytes_per_second?: number; phase?: string } | null;
}
export interface RootView { name: string; path: string; available: boolean; free_bytes: number | null; total_bytes: number | null }
export interface ExecutorStatus {
  machine_id: string; halted: boolean; confirm_run: boolean; jobs: JobView[];
  pending_approvals: { id: string; tool: string; summary: string }[]; roots: RootView[]; allowed_executables: string[];
}
export interface Registration { client: string; config_path: string; client_found: boolean; registered: boolean; stale: boolean }

const call = <T,>(command: string, args: string[] = [], input?: string) => invoke<T>('executor_request', { command, args, input });

export const executorStatus = () => call<ExecutorStatus>('status');
export const stopAll = () => call('stop-all');
export const resume = () => call('resume');
export const stopJob = (id: string) => call('stop', [id]);
export const setRoot = (name: string, path: string) => call('set-root', [name, path]);
export const removeRoot = (name: string) => call('remove-root', [name]);
export const setConfirmRun = (on: boolean) => call('confirm-run', [on ? 'on' : 'off']);
export const tokenStored = () => call<{ stored: boolean }>('token-status').then(r => r.stored);
/** The token goes to the backend's stdin and from there into Windows Credential Manager. */
export const saveToken = (token: string) => call('set-token', [], token);
export const clearToken = () => call('clear-token');
export const registration = () => call<Registration>('registration');
export const register = () => call<Registration>('register');
export const unregister = () => call<Registration>('unregister');
