import 'server-only';
import { prisma } from './prisma';
import { ensureSchema } from '@/data/schema-sync';

/**
 * سجل محاولات نشر الإعلان: كل ضغطة «نشر» تترك أثراً بنتيجتها (نُشر / رُفض وسببه / منعها المتصفح / فشل
 * الإرسال). بدونه لا يبقى للمحاولة الفاشلة أي أثر، فلا تُعرف شكوى «أضغط نشر ولا ينزل» من أين.
 * لا يُحفظ فيه نص الإعلان ولا أرقام: المرحلة والنتيجة فقط.
 */
export type AdAttemptStage = 'server' | 'client-block' | 'client-send-failed';

/** وجهة التحويل من خطأ redirect الداخلي في Next (النتيجة الفعلية لمحاولة النشر). */
export function redirectTarget(error: unknown): string | null {
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest !== 'string' || !digest.startsWith('NEXT_REDIRECT;')) return null;
  const parts = digest.split(';');
  // NEXT_REDIRECT;<نوع>;<الرابط وقد يحوي فواصل منقوطة>;<الحالة>;
  return parts.slice(2, -2).join(';') || null;
}

/** يختصر الوجهة إلى نتيجة مقروءة بلا معرّفات خاصة. */
export function attemptOutcome(target: string | null, error?: unknown): string {
  if (target) {
    const [path, query = ''] = target.split('?');
    const q = new URLSearchParams(query);
    if (q.get('error')) return `rejected:${q.get('error')}${q.get('cmsg') ? `: ${q.get('cmsg')}` : ''}`.slice(0, 200);
    if (q.get('published') || q.get('added') === '1') return 'published';
    if (q.get('pending') || q.get('added') === 'pending') return 'pending-approval';
    if (q.get('scheduled')) return 'scheduled';
    if (q.get('censored')) return 'published-censored';
    if (q.get('sub') === 'expired') return 'rejected:store-sub-expired';
    if (q.get('idexpired')) return 'rejected:identity-expired';
    if (path === '/login') return 'rejected:not-signed-in';
    return `redirect:${path}`.slice(0, 120);
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return `error:${msg}`.slice(0, 300);
}

export async function logAdAttempt(data: { userId: number; stage: AdAttemptStage; outcome: string; dest?: string; bytes?: number }): Promise<void> {
  try {
    if (!Number.isSafeInteger(data.userId) || data.userId <= 0) return;
    await ensureSchema();
    await prisma.$executeRaw`INSERT INTO ad_attempts (user_id, stage, outcome, dest, bytes) VALUES (${data.userId}, ${data.stage}, ${data.outcome.slice(0, 300)}, ${(data.dest || '').slice(0, 10)}, ${Math.max(0, Math.min(2_000_000_000, Math.trunc(data.bytes || 0)))})`;
  } catch { /* التسجيل لا يُفشل النشر */ }
}
