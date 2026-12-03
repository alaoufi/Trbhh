import { BadgeCheck, Check, ExternalLink } from 'lucide-react';
import { requireAdminPage } from '@/lib/access-control/guards';
import { AccessBoundary } from '@/components/access-boundary';
import { getSetting, SETTING_DOMAIN_VERIFICATION } from '@/lib/settings';
import { cleanDomainVerification, DOMAIN_VERIFICATION_DEFAULT, domainVerificationTag, DOMAIN_VERIFICATION_ERROR } from '@/lib/domain-verification';
import { primaryOrigin } from '@/lib/public-origin';
import { saveDomainVerificationAction } from './actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'إثبات ملكية النطاق' };

export default async function DomainVerificationPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  await requireAdminPage('/admin/domain-verification');
  const { saved, error } = await searchParams;
  const code = cleanDomainVerification(await getSetting(SETTING_DOMAIN_VERIFICATION, DOMAIN_VERIFICATION_DEFAULT));
  const tag = domainVerificationTag(code);
  const host = primaryOrigin.replace(/^https?:\/\//, '');

  return (
    <div className="max-w-xl space-y-4">
      <div className="flex items-center gap-2">
        <BadgeCheck className="h-6 w-6 text-primary" />
        <h1 className="text-xl font-bold text-primary">إثبات ملكية النطاق</h1>
      </div>
      <p className="text-sm text-muted-foreground">
        لإثبات ملكية النطاق <b dir="ltr">{host}</b> في منصة المركز السعودي للأعمال بطريقة «Meta Tag»: الصق الرمز هنا فيظهر وسمه في رأس كل صفحات الموقع فور الحفظ.
      </p>

      {saved === '1' && <div role="status" className="flex items-center gap-2 rounded-lg border border-green-300 bg-green-50 p-3 text-sm text-green-800"><Check className="h-4 w-4" /> تم حفظ الرمز، وهو ظاهر الآن في رأس الصفحات.</div>}
      {saved === 'deleted' && <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">تم حذف الرمز، ولم يعد الوسم يظهر في الصفحات.</div>}
      {saved === 'same' && <div role="status" className="rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm text-slate-700">لا تغيير: الرمز المحفوظ هو نفسه.</div>}
      {error === 'invalid' && <div role="alert" className="rounded-lg border-2 border-red-400 bg-red-50 p-3 text-sm font-bold text-red-800">{DOMAIN_VERIFICATION_ERROR}</div>}

      <AccessBoundary module="domain_verification" action="manage_settings">
        <form action={saveDomainVerificationAction} className="space-y-3 rounded-xl border border-primary/20 bg-card p-4">
          <label className="block space-y-1 text-sm">
            <span className="font-bold">الصق الرمز أو الوسم كما يظهر في منصة المركز السعودي للأعمال</span>
            <textarea name="code" defaultValue={code} dir="ltr" rows={3} maxLength={600} spellCheck={false} autoComplete="off"
              className="w-full rounded-lg border px-3 py-2 font-mono text-sm" placeholder={'<meta name="domain-verification" content="…">'} />
          </label>
          <p className="text-xs text-muted-foreground">يُقبل الوسم كاملاً، أو صيغة <span dir="ltr">domain-verification=…</span>، أو الرمز وحده. لحذف الوسم: أفرغ الحقل ثم احفظ.</p>
          <button type="submit" className="rounded-lg bg-primary px-5 py-2 text-sm font-bold text-white">حفظ</button>
        </form>
      </AccessBoundary>

      <div className="space-y-2 rounded-xl border bg-card p-4 text-sm">
        <h2 className="font-bold">المعاينة</h2>
        {tag ? (
          <>
            <p className="text-muted-foreground">هذا الوسم يُرسل الآن في رأس كل صفحة:</p>
            <pre dir="ltr" className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-slate-900 p-3 text-left text-xs text-green-300">{tag}</pre>
          </>
        ) : (
          <p className="text-muted-foreground">لا يوجد رمز محفوظ، فلا يظهر أي وسم في الصفحات.</p>
        )}
        <a href={`${primaryOrigin}/`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-bold text-primary underline">
          <ExternalLink className="h-4 w-4" /> افتح الصفحة الرئيسية لفحص مصدرها
        </a>
        <p className="text-xs text-muted-foreground">بعد فتحها: من الحاسب اضغط <span dir="ltr">Ctrl+U</span> وابحث عن <span dir="ltr">domain-verification</span>. ثم اضغط «تحقق» في منصة المركز السعودي للأعمال، ولا تحذف الرمز بعد نجاح التحقق.</p>
      </div>
    </div>
  );
}
