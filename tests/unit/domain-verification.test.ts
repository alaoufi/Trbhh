import { describe, expect, it } from 'vitest';
import { cleanDomainVerification, parseDomainVerification, domainVerificationTag, DOMAIN_VERIFICATION_ERROR } from '@/lib/domain-verification';

const ok = (code: string) => ({ ok: true, code });
const bad = { ok: false, error: DOMAIN_VERIFICATION_ERROR };

describe('رمز إثبات ملكية النطاق', () => {
  it('يستخرج الرمز من الأشكال الثلاثة', () => {
    expect(parseDomainVerification(' abc123-XYZ ')).toEqual(ok('abc123-XYZ'));
    expect(parseDomainVerification('<meta name="domain-verification" content="abc123-XYZ">')).toEqual(ok('abc123-XYZ'));
    expect(parseDomainVerification("<meta content='a.b_c:12' name='domain-verification' />")).toEqual(ok('a.b_c:12'));
    expect(parseDomainVerification('domain-verification=abc123-XYZ')).toEqual(ok('abc123-XYZ'));
    expect(parseDomainVerification('"domain-verification=abc123-XYZ"')).toEqual(ok('abc123-XYZ'));
  });
  it('النص الفارغ يحذف الوسم', () => {
    expect(parseDomainVerification('')).toEqual(ok(''));
    expect(parseDomainVerification('   ')).toEqual(ok(''));
  });
  it('يرفض القصير والطويل والحروف غير المسموحة ومحاولات الحقن', () => {
    for (const v of [
      'abc1234', 'x'.repeat(201), 'abc 12345', 'abcd=12345', 'abc/12345+', 'رمز-عربي-123',
      '"><script>alert(1)</script>',
      '<meta name="domain-verification" content="abc12345"><script>alert(1)</script>',
      '<meta name="domain-verification" content="abc12345\\"><script>">',
      '<meta name="other" content="abc12345">',
      '<meta name="domain-verification">',
      '<script>abc12345</script>',
      'domain-verification=abc"><b>',
      'domain-verification=',
    ]) expect(parseDomainVerification(v), v).toEqual(bad);
  });
  it('القيمة المحفوظة غير الآمنة لا تصل رأس الصفحة', () => {
    expect(cleanDomainVerification('abc123-XYZ')).toBe('abc123-XYZ');
    expect(cleanDomainVerification('"><script>')).toBe('');
    expect(cleanDomainVerification('')).toBe('');
    expect(domainVerificationTag('abc123-XYZ')).toBe('<meta name="domain-verification" content="abc123-XYZ">');
    expect(domainVerificationTag('a"b')).toBe('');
  });
});
