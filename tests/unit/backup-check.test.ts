import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
const notify = vi.fn(async () => {});
const logClientError = vi.fn(async () => {});
const r2 = { cfg: {} as object | null, list: vi.fn() };
vi.mock('server-only', () => ({}));
vi.mock('@/lib/r2', () => ({ r2BackupConfig: () => r2.cfg, r2List: (...a: unknown[]) => r2.list(...a), r2Read: vi.fn() }));
vi.mock('@/lib/settings', () => ({
  getSetting: async (k: string, d: string) => store.get(k) ?? d,
  setSetting: async (k: string, v: string) => { store.set(k, v); },
}));
vi.mock('@/lib/prisma', () => ({ prisma: { users: { findMany: async () => [{ id: BigInt(1) }, { id: BigInt(7) }] } } }));
vi.mock('@/lib/notify', () => ({ notify }));
vi.mock('@/lib/error-log', () => ({ logClientError }));

import { backupAlertText, backupVerdict, runBackupCheck, uploadState } from '@/lib/cloud-backup';

const now = new Date('2026-12-25T06:00:00Z');
const obj = (day: string, size = 40_000_000) => ({ key: `daily/trbhh-${day}T03-17-04Z.tar.gpg`, size, lastModified: `${day}T03:19:00.000Z` });
const meta = (day: string) => ({ key: `daily/trbhh-${day}T03-17-04Z.json`, size: 300, lastModified: `${day}T03:19:05.000Z` });

beforeEach(() => { store.clear(); notify.mockClear(); logClientError.mockClear(); r2.cfg = {}; r2.list.mockReset(); });

describe('الحكم على رفع النسخة اليومية إلى R2', () => {
  it('نسخة اليوم مرفوعة بحجمها ووصفها ← سليم', () => {
    const v = backupVerdict({ configured: true, objects: [obj('2026-12-25'), meta('2026-12-25'), obj('2026-12-24'), meta('2026-12-24')], now });
    expect(v).toEqual({ ok: true, reason: '', lastGood: { key: obj('2026-12-25').key, at: '2026-12-25T03:19:00.000Z', size: 40_000_000 } });
  });
  it('نسخة اليوم غائبة ← فشل يذكر العمر وآخر نسخة ناجحة', () => {
    const v = backupVerdict({ configured: true, objects: [obj('2026-12-23'), meta('2026-12-23')], now });
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('نسخة اليوم لم تُرفع');
    expect(v.reason).toContain('50 ساعة');
    expect(v.lastGood?.at).toBe('2026-12-23T03:19:00.000Z');
    expect(backupAlertText(v)).toContain('آخر نسخة ناجحة: 23 ديسمبر 2026');
  });
  it('رفع ناقص: بلا ملف وصف أو بحجم صغير ← فشل، وآخر ناجحة هي السابقة', () => {
    const noMeta = backupVerdict({ configured: true, objects: [obj('2026-12-25'), obj('2026-12-24'), meta('2026-12-24')], now });
    expect(noMeta.ok).toBe(false);
    expect(noMeta.reason).toContain('ملف الوصف لم يُرفع');
    expect(noMeta.lastGood?.key).toBe(obj('2026-12-24').key);
    const tiny = backupVerdict({ configured: true, objects: [obj('2026-12-25', 1200), meta('2026-12-25')], now });
    expect(tiny.ok).toBe(false);
    expect(tiny.lastGood).toBeNull();
  });
  it('مخزن غير مربوط، أو تعذّر الوصول، أو فارغ ← فشل بسببه', () => {
    expect(backupVerdict({ configured: false, now }).reason).toContain('غير مربوط');
    expect(backupVerdict({ configured: true, listError: 'تعذّر قراءة قائمة المخزن (401)', now }).reason).toContain('401');
    expect(backupVerdict({ configured: true, objects: [], now }).reason).toContain('لا توجد أي نسخة يومية');
  });
  it('حالة الرفع لكل نسخة', () => {
    expect(uploadState(obj('2026-12-25'), true)).toEqual({ ok: true, label: 'مرفوعة ومكتملة' });
    expect(uploadState(obj('2026-12-25'), false).ok).toBe(false);
  });
});

describe('التنبيه', () => {
  it('لا تنبيه عند نجاح الرفع', async () => {
    r2.list.mockResolvedValue([obj('2026-12-25'), meta('2026-12-25')]);
    expect((await runBackupCheck(now)).ok).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    expect(logClientError).not.toHaveBeenCalled();
    expect(store.get('backup_check_status')).toBe('ok');
  });
  it('تنبيه لكل مشرف عند غياب الرفع، مرة واحدة في اليوم', async () => {
    r2.list.mockResolvedValue([obj('2026-12-23'), meta('2026-12-23')]);
    await runBackupCheck(now);
    expect(notify).toHaveBeenCalledTimes(2);
    const [uid, opts] = notify.mock.calls[0] as unknown as [number, { title: string; route: string }];
    expect(uid).toBe(1);
    expect(opts.route).toBe('/admin/backup');
    expect(opts.title).toContain('نسخة اليوم لم تُرفع');
    expect(opts.title).toContain('آخر نسخة ناجحة: 23 ديسمبر 2026');
    expect(logClientError).toHaveBeenCalledTimes(1);
    expect(store.get('backup_check_status')).toBe('fail');
    await runBackupCheck(new Date('2026-12-25T07:00:00Z'));
    expect(notify).toHaveBeenCalledTimes(2);
    await runBackupCheck(new Date('2026-12-26T07:00:00Z'));
    expect(notify).toHaveBeenCalledTimes(4);
  });
  it('تنبيه عند فشل الوصول للمخزن أو عدم ربطه', async () => {
    r2.list.mockRejectedValue(new Error('تعذّر قراءة قائمة المخزن (401)'));
    await runBackupCheck(now);
    expect((notify.mock.calls[0] as unknown as [number, { title: string }])[1].title).toContain('401');
    notify.mockClear(); store.clear(); r2.cfg = null;
    await runBackupCheck(now);
    expect(notify).toHaveBeenCalled();
  });
});
