/**
 * رمز إثبات ملكية النطاق (المركز السعودي للأعمال، طريقة Meta Tag).
 * الرمز عام يظهر في مصدر الصفحة، فلا يُشفَّر. يُقبل بحروف وأرقام ورموز آمنة فقط،
 * فلا يدخل نص الإدارة وسوماً في رأس الصفحة.
 */
export const DOMAIN_VERIFICATION_ERROR = 'الرمز غير صالح: الصق الرمز أو الوسم كما يظهر في منصة المركز السعودي للأعمال';
/** رمز trbhh.sa الثابت: يُستعمل ما دام المشرف لم يحفظ رمزاً آخر أو يحذفه من الصفحة. الرمز عام. */
export const DOMAIN_VERIFICATION_DEFAULT = '53f6f64f1f8c447326d808ed4d9b458bca1926930ff2e6c9579962061547ae0f';
export const DOMAIN_VERIFICATION_LOG = 'رمز إثبات ملكية النطاق';

export type DomainVerificationInput = { ok: true; code: string } | { ok: false; error: string };

/**
 * يستخرج الرمز مما يلصقه المشرف بأحد ثلاثة أشكال:
 * الوسم كاملاً `<meta name="domain-verification" content="…">`، أو صيغة DNS
 * `domain-verification=…`، أو الرمز وحده. النص الفارغ = حذف الوسم (ok مع رمز فارغ).
 */
export function parseDomainVerification(input: string): DomainVerificationInput {
  let v = String(input ?? '').trim();
  if (!v) return { ok: true, code: '' };
  const bad: DomainVerificationInput = { ok: false, error: DOMAIN_VERIFICATION_ERROR };
  if (v.length > 600) return bad;
  if (v.includes('<')) {
    // وسم meta واحد فقط، باسم domain-verification، وبأي ترتيب للخصائص.
    if (!/^<meta\s[^<>]*>$/i.test(v) || !/\sname\s*=\s*["']domain-verification["']/i.test(v)) return bad;
    const content = v.match(/\scontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (!content) return bad;
    v = (content[1] ?? content[2] ?? '').trim();
  } else {
    const dns = v.match(/^["']?domain-verification\s*=\s*(.*?)["']?$/i);
    if (dns) v = dns[1].trim();
  }
  return /^[A-Za-z0-9._:-]{8,200}$/.test(v) ? { ok: true, code: v } : bad;
}

/** قراءة القيمة المحفوظة قبل وضعها في رأس الصفحة: أي قيمة فيها حرف غير آمن تُهمل كلها. */
export function cleanDomainVerification(stored: string): string {
  const v = String(stored ?? '').trim();
  return /^[A-Za-z0-9._=+\/:-]{1,200}$/.test(v) ? v : '';
}

/** الوسم كما يُرسل في رأس الصفحة (للمعاينة في لوحة الإدارة). */
export function domainVerificationTag(code: string): string {
  const c = cleanDomainVerification(code);
  return c ? `<meta name="domain-verification" content="${c}">` : '';
}
