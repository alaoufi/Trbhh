import { describe, expect, it } from 'vitest';
import { adFormIssues, AD_UPLOAD_MAX_BYTES } from '@/lib/ad-form-check';

const base = { invalid: [], hasContactFields: true, phone: '0500000000', whatsapp: '', uploadBytes: 0 };

describe('ad form check', () => {
  it('passes a complete form', () => {
    expect(adFormIssues(base)).toEqual([]);
  });
  it('lists every missing item by its Arabic name, once', () => {
    const out = adFormIssues({ ...base, invalid: [{ name: 'title', label: '' }, { name: 'pledge', label: '' }, { name: 'title', label: '' }, { name: 'cf_12', label: 'عدد الغرف' }, { name: 'cf_13', label: '' }] });
    expect(out).toHaveLength(4);
    expect(out[0]).toBe('عنوان الإعلان');
    expect(out[1]).toContain('التعهّد');
    expect(out[2]).toBe('عدد الغرف');
    expect(out[3]).toBe('حقل مطلوب لم يُكمل');
  });
  it('requires a phone or whatsapp only when the form has those fields', () => {
    expect(adFormIssues({ ...base, phone: ' ', whatsapp: '' })).toHaveLength(1);
    expect(adFormIssues({ ...base, phone: '', whatsapp: '9665' })).toEqual([]);
    expect(adFormIssues({ ...base, hasContactFields: false, phone: '', whatsapp: '' })).toEqual([]);
  });
  it('reports uploads above the limit with sizes', () => {
    expect(adFormIssues({ ...base, uploadBytes: AD_UPLOAD_MAX_BYTES })).toEqual([]);
    const out = adFormIssues({ ...base, uploadBytes: 70 * 1024 * 1024 });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('70');
    expect(out[0]).toContain('55');
  });
});

import { vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/lib/secret-settings', () => ({ SECRET_SETTING_KEYS: new Set(), isSealed: () => false, openSetting: (_k: string, v: string) => v, sealSetting: (_k: string, v: string) => v }));
import { clampAdMaxImages } from '@/lib/settings';

describe('repeat guard in the form', () => {
  const stuffed = { ...base, title: 'تأجير تأجير تأجير', detail: 'تأجير تأجير تأجير رافعات معدات' };
  it('does not check repetition when the guard is off', () => {
    expect(adFormIssues(stuffed)).toEqual([]);
    expect(adFormIssues({ ...stuffed, repeatGuard: false })).toEqual([]);
  });
  it('names the repeated word when the guard is on', () => {
    const out = adFormIssues({ ...stuffed, repeatGuard: true });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('تاجير');
  });
});

describe('ad image limit', () => {
  it('keeps the limit between 1 and 10 and defaults to 4', () => {
    expect(clampAdMaxImages(4)).toBe(4);
    expect(clampAdMaxImages(0)).toBe(1);
    expect(clampAdMaxImages(-3)).toBe(1);
    expect(clampAdMaxImages(99)).toBe(10);
    expect(clampAdMaxImages(6.9)).toBe(6);
    expect(clampAdMaxImages(NaN)).toBe(4);
  });
});
