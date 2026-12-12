import { invoke } from '@tauri-apps/api/core';

// Mirrors apps/shelf/LocalShelf.Host/Snapshot.cs.
export type Retention = '5m' | '15m' | '1d';
export interface ShelfItem { id: string; name: string; kind: 'file' | 'folder'; size: number; sharedAt: string; expiresAt: string; retention?: Retention }
export interface ClipItem { id: string; kind: 'text' | 'image'; name: string; preview: string; size: number; expiresAt: string }
export interface NearbyDevice { id: string; name: string; status: string; online: boolean; paired: boolean; fingerprint: string; files: ShelfItem[]; clipboard: ClipItem[] }
export interface Transfer { id: string; name: string; device: string; total: number; done: number; progress: number; speed: number; status: string }
export interface Backup { id: string; name: string; originalPath: string; size: number; createdAt: string; expiresAt: string }
export interface ShelfState {
  device: { name: string; fingerprint: string; pairCode: string; pairCodeExpiresAt: string };
  shelf: ShelfItem[]; clipboard: ClipItem[]; devices: NearbyDevice[]; transfers: Transfer[]; history: Backup[];
}
export interface ShelfStatus { state: 'idle' | 'starting' | 'ready' | 'failed' | 'stopped'; code?: string; message?: string }
export type ShelfEvent =
  | { event: 'ready' | 'state'; state: ShelfState }
  | { event: 'notice'; message: string; error?: boolean }
  | { event: 'fatal'; code: string; message: string }
  | { event: 'stopped'; status: ShelfStatus };

export interface PullPlan { kind: 'file' | 'folder'; destination: string; conflict: 'none' | 'identical' | 'different'; existingSha256?: string; keepBothPath?: string }
export type PullMode = 'new' | 'overwrite' | 'keep_both';

const call = <T,>(method: string, params: Record<string, unknown> = {}) => invoke<T>('shelf_request', { method, params });

export const shelfStatus = (activate = false) => invoke<ShelfStatus>('shelf_status', { activate });
export const shelfSnapshot = () => call<ShelfState>('snapshot');
export const publish = (paths: string[], retention: Retention = '15m') => call<{ started: number }>('publish', { paths, retention });
export const unshare = (id: string) => call('unshare', { id });
export const pair = (deviceId: string, code: string) => call<{ name: string }>('pair', { deviceId, code });
export const refreshShelf = () => call('refresh');
export const planPull = (deviceId: string, fileId: string, directory?: string) => call<PullPlan>('plan_pull', { deviceId, fileId, directory });
export const pull = (deviceId: string, fileId: string, destination: string, mode: PullMode, existingSha256?: string) =>
  call<{ destination: string }>('pull', { deviceId, fileId, destination, mode, existingSha256 });
export const shareText = (text: string, retention: Retention = '15m') => call('share_text', { text, retention });
export const remoteClipboard = (deviceId: string, itemId: string) => call<{ kind: 'text'; text: string } | { kind: 'image'; path: string }>('remote_clipboard', { deviceId, itemId });
export const restoreBackup = (id: string) => call('restore_backup', { id });
export const deleteBackup = (id: string) => call('delete_backup', { id });
