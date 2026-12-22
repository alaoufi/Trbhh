import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/data/schema-sync', () => ({ ensureSchema: vi.fn() }));
vi.mock('@/lib/settings', () => ({ getSetting: vi.fn(), setSetting: vi.fn() }));

import { clampFreePlan, freePlanLabel, freePlanUsage } from '@/lib/packages';

const now = new Date('2026-12-22T12:00:00Z');
const ago = (hours: number) => new Date(now.getTime() - hours * 3600_000);

describe('الباقة المجانية: عدد إعلانات كل عدد أيام', () => {
  it('إعلان واحد كل يومين = واحد خلال 48 ساعة', () => {
    const plan = { ads: 1, days: 2 };
    expect(freePlanUsage(plan, [], now)).toEqual({ used: 0, remaining: 1, nextAt: null });
    expect(freePlanUsage(plan, [ago(47)], now)).toEqual({ used: 1, remaining: 0, nextAt: new Date(ago(47).getTime() + 48 * 3600_000) });
    expect(freePlanUsage(plan, [ago(49)], now)).toEqual({ used: 0, remaining: 1, nextAt: null });
  });
  it('عدة إعلانات: الموعد التالي حين يخرج أقدم المحسوب من النافذة', () => {
    const plan = { ads: 3, days: 7 };
    expect(freePlanUsage(plan, [ago(1), ago(30)], now).remaining).toBe(1);
    const full = freePlanUsage(plan, [ago(1), ago(30), ago(100), ago(200)], now);
    expect(full.remaining).toBe(0);
    expect(full.nextAt).toEqual(new Date(ago(100).getTime() + 7 * 86400_000));
  });
  it('تواريخ مستقبلية لا تُحسب', () => {
    expect(freePlanUsage({ ads: 1, days: 2 }, [new Date(now.getTime() + 3600_000)], now).remaining).toBe(1);
  });
  it('قيم الإدارة تُضبط ضمن الحدود', () => {
    expect(clampFreePlan(true, '0', '-3')).toEqual({ on: true, ads: 1, days: 2 });
    expect(clampFreePlan(false, '5', '9999')).toEqual({ on: false, ads: 5, days: 365 });
    expect(clampFreePlan(true, 'abc', null)).toEqual({ on: true, ads: 1, days: 2 });
  });
  it('نص القاعدة للعضو', () => {
    expect(freePlanLabel({ ads: 1, days: 2 })).toBe('إعلان واحد كل يومين (48 ساعة)');
    expect(freePlanLabel({ ads: 3, days: 7 })).toBe('3 إعلانات كل 7 أيام (168 ساعة)');
    expect(freePlanLabel({ ads: 2, days: 1 })).toBe('إعلانان كل يوم (24 ساعة)');
  });
});

import { remainingLabel } from '@/components/free-ad-countdown';
describe('المدة المتبقية للإعلان المجاني التالي', () => {
  it('ساعات ودقائق بصيغة عربية', () => {
    expect(remainingLabel(5 * 3600_000 + 12 * 60_000)).toBe('5 ساعات و12 دقيقة');
    expect(remainingLabel(47 * 3600_000)).toBe('47 ساعة');
    expect(remainingLabel(3600_000 + 60_000)).toBe('ساعة واحدة ودقيقة واحدة');
    expect(remainingLabel(20_000)).toBe('دقيقة واحدة');
    expect(remainingLabel(2 * 3600_000 + 2 * 60_000)).toBe('ساعتان ودقيقتان');
  });
});
