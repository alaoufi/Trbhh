'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireAccess } from '@/lib/access-control/guards';
import { getSetting, setSetting, SETTING_DOMAIN_VERIFICATION } from '@/lib/settings';
import { cleanDomainVerification, DOMAIN_VERIFICATION_DEFAULT, parseDomainVerification, DOMAIN_VERIFICATION_LOG } from '@/lib/domain-verification';
import { logAdmin } from '@/lib/audit';

const PAGE = '/admin/domain-verification';

/** حفظ الرمز أو حذفه (نص فارغ). الصلاحية تُفحص هنا لا في الواجهة فقط، وكل تغيير يُسجَّل. */
export async function saveDomainVerificationAction(formData: FormData): Promise<void> {
  const session = await requireAccess('domain_verification', 'manage_settings');
  const parsed = parseDomainVerification(String(formData.get('code') ?? ''));
  if (!parsed.ok) redirect(`${PAGE}?error=invalid`);
  const before = cleanDomainVerification(await getSetting(SETTING_DOMAIN_VERIFICATION, DOMAIN_VERIFICATION_DEFAULT));
  if (parsed.code === before) redirect(`${PAGE}?saved=same`);
  await setSetting(SETTING_DOMAIN_VERIFICATION, parsed.code);
  // الرمز عام (يظهر في مصدر الصفحة) فيُكتب في السجل كما هو.
  await logAdmin(session.uid, DOMAIN_VERIFICATION_LOG, parsed.code ? 'حفظ' : 'حذف',
    parsed.code ? `الرمز: ${parsed.code}${before ? ` (السابق: ${before})` : ''}` : `حُذف الرمز: ${before}`);
  revalidatePath('/', 'layout');
  redirect(`${PAGE}?saved=${parsed.code ? '1' : 'deleted'}`);
}
