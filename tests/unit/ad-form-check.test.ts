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
