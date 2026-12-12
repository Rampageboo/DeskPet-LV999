import { describe, expect, it } from 'vitest';
import { filterShelfItems, formatBytes, formatPairCode, groupFingerprint, shelfError, timeLeft, transferProgress, translateStatus, validRetention } from '../apps/desktop/src/features/shelf/format.js';
import type { ShelfItem } from '../apps/desktop/src/features/shelf/api.js';

describe('shelf display helpers', () => {
  it('formats sizes with one decimal under 100 and none above', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(250 * 1024 * 1024)).toBe('250 MB');
    expect(formatBytes(3 * 1024 ** 4)).toBe('3.0 TB');
  });

  it('counts down in minutes, then hours, and reports expiry', () => {
    const now = Date.parse('2026-12-06T10:00:00Z');
    expect(timeLeft('2026-12-06T10:04:01Z', now)).toBe('还剩 5 分钟');
    expect(timeLeft('2026-12-06T11:00:00Z', now)).toBe('还剩 1 小时');
    expect(timeLeft('2026-12-06T11:30:00Z', now)).toBe('还剩 1 小时 30 分钟');
    expect(timeLeft('2026-12-06T09:59:00Z', now)).toBe('已过期');
    expect(timeLeft('not a date', now)).toBe('已过期');
  });

  it('groups the security ID and pair code the same way on both computers', () => {
    expect(groupFingerprint('ab:cd:ef:01:23:45:67:89:aa:bb:cc:dd:ee:ff:00:11:22')).toBe('ABCD EF01 2345 6789 AABB CCDD EEFF 0011');
    expect(formatPairCode('123456')).toBe('123 456');
    expect(formatPairCode('12')).toBe('12');
  });

  it('translates known engine statuses and passes others through', () => {
    expect(translateStatus('Verified')).toBe('已完成并校验');
    expect(translateStatus('Something new')).toBe('Something new');
  });

  it('handles unavailable measurements, malformed preferences and progress safely', () => {
    expect(formatBytes(Number.NaN)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
    expect(transferProgress(Number.NaN)).toBe(0);
    expect(transferProgress(2)).toBe(1);
    expect(transferProgress(-0.1)).toBe(0);
    expect(validRetention('old-value')).toBe('15m');
    expect(validRetention('1d')).toBe('1d');
  });

  it('filters names and kinds and sorts a copy without reordering engine state', () => {
    const items: ShelfItem[] = [
      { id: 'a', name: 'Photo 10.png', kind: 'file', size: 30, sharedAt: '2026-12-06T10:00:00Z', expiresAt: '' },
      { id: 'b', name: 'photo 2.png', kind: 'file', size: 10, sharedAt: '2026-12-06T11:00:00Z', expiresAt: '' },
      { id: 'c', name: 'Photo Folder', kind: 'folder', size: 20, sharedAt: '2026-12-06T12:00:00Z', expiresAt: '' },
    ];
    expect(filterShelfItems(items, ' PHOTO ', 'file', 'name').map(item => item.id)).toEqual(['b', 'a']);
    expect(filterShelfItems(items, '', 'all', 'size').map(item => item.id)).toEqual(['a', 'c', 'b']);
    expect(filterShelfItems(items, '', 'folder', 'newest').map(item => item.id)).toEqual(['c']);
    expect(filterShelfItems(items, 'missing', 'all', 'newest')).toEqual([]);
    expect(items.map(item => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('shows useful localized errors without rendering arbitrary objects', () => {
    expect(shelfError(new Error('That computer is no longer visible. Refresh and try again.'))).toContain('刷新');
    expect(shelfError({ message: '磁盘空间不足' })).toBe('磁盘空间不足');
    expect(shelfError({ internal: 'detail' })).toBe('操作未完成，请稍后重试。');
  });
});
