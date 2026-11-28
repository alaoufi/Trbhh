/**
 * فحص نموذج الإعلان في المتصفح قبل الإرسال: يجمع كل النواقص في قائمة واحدة تُعرض للعضو،
 * بدل فحص المتصفح الصامت (فقاعته تظهر تحت نافذة المعاينة فلا يراها أحد).
 */
import { keywordStuffingDetail, stuffingMessage } from '@/domain/text';

export const AD_UPLOAD_MAX_BYTES = 55 * 1024 * 1024; // أقل قليلاً من حد الخادم (60 ميجا) لهامش ترويسات النموذج

const LABELS: Record<string, string> = {
  title: 'عنوان الإعلان',
  detail: 'وصف الإعلان',
  price: 'السعر',
  pledge: 'الموافقة على التعهّد (ضع علامة ✓ في مربع التعهّد)',
  category_id: 'القسم',
  subcategory_id: 'القسم الفرعي',
  city_id: 'المنطقة',
  area_id: 'المدينة',
  publishAt: 'موعد الجدولة (تاريخ غير صحيح)',
  old_price: 'السعر قبل الخصم',
};

export type AdFormCheckInput = {
  invalid: { name: string; label: string }[];
  hasContactFields: boolean;
  phone: string;
  whatsapp: string;
  uploadBytes: number;
  maxBytes?: number;
  /** نص العنوان والوصف لفحص التكرار قبل الإرسال (نفس قاعدة الخادم). */
  title?: string;
  detail?: string;
  /** هل قاعدة رفض التكرار مفعّلة من الإدارة؟ إن لم تكن فلا يُفحص التكرار أصلاً. */
  repeatGuard?: boolean;
};

const mb = (bytes: number) => Math.ceil(bytes / (1024 * 1024));

export function adFormIssues(input: AdFormCheckInput): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const f of input.invalid) {
    const text = LABELS[f.name] || f.label.trim() || 'حقل مطلوب لم يُكمل';
    if (!seen.has(text)) { seen.add(text); out.push(text); }
  }
  if (input.hasContactFields && !input.phone.trim() && !input.whatsapp.trim()) out.push('رقم للتواصل: اكتب رقم الجوال أو الواتساب');
  const stuffing = input.repeatGuard ? keywordStuffingDetail(input.title || '', input.detail || '') : null;
  if (stuffing) out.push(stuffingMessage(stuffing));
  const max = input.maxBytes ?? AD_UPLOAD_MAX_BYTES;
  if (input.uploadBytes > max) out.push(`حجم الصور والفيديو والصوت معاً ${mb(input.uploadBytes)} ميجا، والحد ${mb(max)} ميجا — احذف بعض الصور أو اختر فيديو أقصر`);
  return out;
}

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** نص عنوان الحقل نفسه (بلا نصوص الخيارات داخل label يغلّف قائمة). */
function ownLabel(el: Field): string {
  const lab = el.labels?.[0];
  if (!lab) return '';
  for (const n of Array.from(lab.childNodes)) if (n.nodeType === 3 && n.textContent?.trim()) return n.textContent.trim().slice(0, 50);
  return '';
}

/** يقرأ حالة النموذج من الصفحة: الحقول غير المكتملة، أرقام التواصل، ومجموع أحجام الملفات المرفقة. */
export function adFormIssuesFromForm(form: HTMLFormElement, opts: { maxBytes?: number; repeatGuard?: boolean } = {}): string[] {
  const invalid: { name: string; label: string }[] = [];
  let uploadBytes = 0;
  for (const el of Array.from(form.elements) as Field[]) {
    if (el.disabled) continue;
    if (el instanceof HTMLInputElement && el.type === 'file') { if (el.name) for (const file of Array.from(el.files || [])) uploadBytes += file.size; continue; }
    // حقول القسم الفرعي بلا name (قيمها تُرسل مجمّعة في حقل مخفي) لكنها قد تكون مطلوبة: تُفحص هي أيضاً،
    // وإلا مرّت من هنا ورفضها الخادم. ما ليس له name ولا هو مطلوب (حقول مساعدة) يُتجاهل.
    if (!el.name && !el.required) continue;
    if (typeof el.checkValidity === 'function' && !el.checkValidity()) invalid.push({ name: el.name || '', label: ownLabel(el) });
  }
  const val = (n: string) => (form.querySelector(`[name="${n}"]`) as HTMLInputElement | null)?.value || '';
  return adFormIssues({
    invalid,
    hasContactFields: !!form.querySelector('[name="phone"]') || !!form.querySelector('[name="whatsapp"]'),
    phone: val('phone'), whatsapp: val('whatsapp'), uploadBytes, maxBytes: opts.maxBytes, repeatGuard: opts.repeatGuard,
    title: val('title'), detail: val('detail'),
  });
}
