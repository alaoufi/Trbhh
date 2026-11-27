import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/data/schema-sync', () => ({ ensureSchema: vi.fn() }));
vi.mock('@/lib/settings', () => ({ getSetting: vi.fn(), getSettingNum: vi.fn(), getSettingBool: vi.fn(), setSetting: vi.fn() }));
import { clampGraceDays, graceUntil, IDENTITY_GRACE_MAX_DAYS } from '@/lib/identity-plans';

const DAY = 86400_000;
const now = Date.UTC(2026, 10, 27);

describe('identity grace', () => {
  it('clamps the days', () => {
    expect(clampGraceDays(30)).toBe(30);
    expect(clampGraceDays(-5)).toBe(0);
    expect(clampGraceDays(999999)).toBe(IDENTITY_GRACE_MAX_DAYS);
    expect(clampGraceDays(NaN)).toBe(0);
    expect(clampGraceDays(7.9)).toBe(7);
  });
  it('starts from today when there is no running subscription', () => {
    expect(graceUntil(null, 30, now).getTime()).toBe(now + 30 * DAY);
    expect(graceUntil(new Date(now - 10 * DAY), 30, now).getTime()).toBe(now + 30 * DAY);
  });
  it('adds to a running subscription so paid days are not lost', () => {
    expect(graceUntil(new Date(now + 20 * DAY), 30, now).getTime()).toBe(now + 50 * DAY);
  });
});
