/**
 * Runs once when the Next.js server boots (before serving traffic).
 * Guarantees the self-provisioned schema exists before any query — so typed
 * Prisma models can rely on columns like stores.status or users.ban_until
 * even on a freshly restored database.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { ensureSchema } = await import('@/data/schema-sync');
    // حماية حرجة: لا يجوز أن يُعطّل schema-sync تقديم الطلبات مهما تأخّر/تعلّق.
    // ننتظره بحدٍّ أقصى ثم نبدأ الخدمة؛ وهو يُكمل في الخلفية. (قاعدة الإنتاج قائمة
    // أصلاً، فالأعمدة موجودة؛ الانتظار قبل الخدمة يهمّ قاعدة مُستعادة فارغة فقط.)
    const running = ensureSchema().catch((e) => console.error('[schema-sync] failed at boot:', e));
    await Promise.race([running, new Promise((resolve) => setTimeout(resolve, 20000))]);
    // تعبئة حقول الأقسام الفرعية الفارغة من القوالب المطابقة — تلقائياً مرّة واحدة
    // (بعلامة دائمة)، غير متلفة. لا يكسر الإقلاع إن فشل.
    try {
      const { seedEmptyCategoryFields } = await import('@/lib/ad-categories/seed-fields');
      const n = await seedEmptyCategoryFields();
      if (n > 0) console.log(`[seed-fields] filled ${n} empty subcategory field definitions`);
    } catch (e) {
      console.error('[seed-fields] failed at boot:', e);
    }
    // فحص آلي كل ساعة أن النسخة اليومية رُفعت فعلاً إلى R2، مع تنبيه المشرفين عند غيابها.
    try { (await import('@/lib/cloud-backup')).startBackupCheckTimer(); } catch (e) { console.error('[backup-check] failed to start:', e); }
  }
}

/**
 * يلتقط أخطاء التصيير الخادمية الحقيقية (React #441 يخفي الرسالة في الإنتاج) ويسجّلها
 * في سجل الأخطاء بالإدارة (/admin/errors) برسالتها وstack الحقيقيين + المسار + digest،
 * فيُكشَف السبب الجذري دون الحاجة لقراءة سجلّ الحاوية يدوياً. لا يكسر الطلب أبداً.
 */
export async function onRequestError(
  error: unknown,
  request: { path?: string; method?: string },
  context?: { routePath?: string; routerKind?: string; routeType?: string },
) {
  try {
    if (process.env.NEXT_RUNTIME !== 'nodejs') return;
    const err = error as (Error & { digest?: string }) | undefined;
    const where = context?.routePath ? ` @ ${context.routePath}` : '';
    const { logClientError } = await import('@/lib/error-log');
    await logClientError({
      message: `[server${context?.routeType ? ':' + context.routeType : ''}] ${err?.message || 'server render error'}${where}`,
      digest: err?.digest,
      stack: err?.stack,
      url: request?.path,
    });
  } catch { /* التسجيل لا يجب أن يكسر الخادم أبداً */ }
}
