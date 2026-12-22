import { getAdMaxImages, adRepeatGuardOn } from '@/lib/settings';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getCountries, getCities, getAreas } from '@/lib/data';
import { AdForm } from '@/components/ad-form';
import { FreeAdCountdown, remainingLabel } from '@/components/free-ad-countdown';
import { getCategoryFormConfig } from '@/lib/ad-categories/service';
import { getSettingBool, SETTING_ADS_APPROVAL } from '@/lib/settings';
import { createAdAction } from '../actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'أضف إعلان' };

export default async function NewAdPage({ searchParams }: { searchParams: Promise<{ cmsg?: string; error?: string; left?: string; max?: string; hours?: string; wait?: string; cat?: string; banned?: string; dup?: string; price?: string; bal?: string; dest?: string }> }) {
  const allowSchedule = (await getSettingBool('schedule_on', false).catch(() => false)) && !(await getSettingBool(SETTING_ADS_APPROVAL, false).catch(() => false));
  const scheduleMaxDays = await import('@/lib/settings').then((m) => m.getScheduleMaxDays()).catch(() => 30);
  const [dealsOn, stockOn] = await Promise.all([
    import('@/lib/store-extras').then((m) => m.dealsEnabled()).catch(() => false),
    import('@/lib/store-extras').then((m) => m.stockEnabled()).catch(() => false),
  ]);
  // شارة عاجل — عرض تسويقي داخل نموذج النشر (لإعلانات تربح فقط)
  const extras = await import('@/lib/settings').then((m) => m.getAdExtras()).catch(() => null);
  const session = await getSession();
  if (!session) redirect('/login?next=%2Fads%2Fnew');
  const { error, left, max, hours, wait, cat, banned, dup, price, bal, dest, cmsg } = await searchParams;
  // الهوية الفعّالة الحالية (نفس مصدر createAdAction) — لعرضها صريحةً وتحديد المجال افتراضياً
  const active = await import('@/lib/profiles').then((m) => m.getActiveProfile(session.uid)).catch(() => null);
  // الوجهة: المعامل الصريح يفصل (store/personal)، وإلا تُشتقّ من مجال الهوية الفعّالة —
  // فما تراه في المبدّل هو ما تنشر فيه فعلاً. استقلالية تامّة: هوية تربح ⇐ تربح، هوية متجر ⇐ متجرها.
  const publishingAsStore = dest === 'store' || (dest !== 'personal' && active?.type === 'store');
  // هوية إضافية بلا اشتراك سارٍ: الخادم يرفض النشر بها. نُظهر ذلك قبل أن يملأ العضو النموذج لا بعده.
  const identityBlocked = !publishingAsStore && active?.type === 'personal' && !active.isDefault
    ? !(await import('@/lib/identity-plans').then((m) => m.getMemberIdentitySub(session.uid)).then((s) => s.active).catch(() => true))
    : false;
  const identityBlockText = identityBlocked ? `الهوية «${active?.name || ''}» هوية إضافية تحتاج اشتراكاً سارياً في باقة الهويات. اشترك من «حسابي ← الهويات» (تُخصم من رصيدك)، أو بدّل للحساب الرئيسي من الشريط أعلى الصفحة، فالنشر به مجاني.` : '';
  // الباقة التي ينشر بها العضو في تربح: اشتراكه، أو المجانية (عدد كل عدد أيام)، أو لا شيء — تُعرض قبل النموذج.
  const access = !publishingAsStore
    ? await import('@/lib/packages').then((m) => m.getPostingAccess(session.uid)).catch(() => null)
    : null;
  const freeLabel = access?.kind === 'free' ? await import('@/lib/packages').then((m) => m.freePlanLabel(access.plan)) : '';
  const postingBlocked = access?.kind === 'needsub' || (access?.kind === 'free' && access.remaining === 0);
  const nextFreeAt = access?.kind === 'free' && access.nextAt
    ? new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { timeZone: 'Asia/Riyadh', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(access.nextAt)
    : '';
  const quota = !publishingAsStore && access?.kind === 'subscribed'
    ? await import('@/lib/packages').then(async (m) => m.adQuota((await m.getUserPackage(session.uid)).adsPerDay, await m.countAdsToday(session.uid))).catch(() => null)
    : null;
  const [countries, cities, areas, user] = await Promise.all([
    getCountries(), getCities(), getAreas(),
    prisma.users.findUnique({ where: { id: BigInt(session.uid) }, select: { phoneNumber: true, phone_whatsapp: true } }),
  ]);
  const balance = await import('@/lib/wallet').then((m) => m.getBalance(session.uid)).catch(() => 0);
  const urgentOffer = extras && extras.urgentPacks.length > 0 && !publishingAsStore
    ? { packs: extras.urgentPacks, balance }
    : undefined;
  // التمييز ⭐ — عرض المدد المسعّرة داخل نموذج النشر (لإعلانات تربح فقط)
  const { getServicePricing, DURATIONS } = await import('@/lib/settings');
  const svc = await getServicePricing().catch(() => null);
  const featuredOpts = svc && !publishingAsStore
    ? DURATIONS.map((d) => ({ key: d.key, label: d.label, price: svc.featured[d.key] })).filter((o) => o.price > 0)
    : [];
  const featuredOffer = featuredOpts.length ? { options: featuredOpts, balance } : undefined;
  // «أنشر باسم…» — إن كان للعضو متجر نشط يختار: باسمه الشخصي أو باسم متجره (عزل الهويات)
  const myStore = await import('@/lib/merchant').then(async (m) => {
    const sid = await m.storeIdOfUser(session.uid).catch(() => 0);
    if (!sid) return null;
    const meta = await m.getStoreMeta(sid).catch(() => null);
    return meta && meta.status === 1 ? { id: sid, name: meta.storeName || 'متجري' } : null;
  }).catch(() => null);
  const storeSub = publishingAsStore && myStore
    ? await import('@/lib/subscription').then((m) => m.getStoreSub(myStore.id)).catch(() => null)
    : null;
  const storeSubPricing = publishingAsStore && myStore
    ? await import('@/lib/settings').then((m) => m.getStoreSubPricing()).catch(() => null)
    : null;
  const storeSubscriptionBlocked = !!(storeSub?.enabled && storeSub.state === 'suspended');
  const lowestStorePlanPrice = storeSubPricing
    ? Math.min(storeSubPricing.monthly, storeSubPricing.sixmo, storeSubPricing.yearly)
    : null;
  const subscriptionAccess = storeSubscriptionBlocked && lowestStorePlanPrice !== null
    ? await import('@/lib/store-subscription-access').then((m) => m.subscriptionAccessMessage({
      balance,
      lowestPlanPrice: lowestStorePlanPrice,
    }))
    : null;
  if (storeSubscriptionBlocked && subscriptionAccess) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="rounded-2xl border-2 border-red-400 bg-red-50 p-5 text-right shadow-sm">
          <h1 className="text-xl font-extrabold text-red-900">إضافة إعلان المتجر متوقفة مؤقتاً</h1>
          <p className="mt-2 text-sm font-bold leading-6 text-red-900">{subscriptionAccess.message}</p>
          <p className="mt-3 rounded-xl bg-white/80 p-3 text-sm text-slate-700">
            الرصيد المتاح: <b className="text-emerald-700">{balance.toFixed(2)} ر.س</b>
            {' · '}أقل خطة تجديد: <b>{lowestStorePlanPrice!.toFixed(2)} ر.س</b>.
          </p>
          <p className="mt-2 text-xs leading-5 text-slate-600">بيانات المتجر وإعلاناته محفوظة، ويعود النشر فور تجديد الاشتراك.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href="/store?sub=expired&from=ad#sub" className="rounded-lg bg-primary px-4 py-2 text-sm font-bold text-white">تجديد اشتراك المتجر</Link>
            {subscriptionAccess.action === 'topup' && <Link href="/account/wallet#topup" className="rounded-lg border-2 border-primary bg-white px-4 py-2 text-sm font-bold text-primary">شحن الرصيد</Link>}
            <Link href="/ads/new?dest=personal" className="rounded-lg border-2 border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700">إضافة إعلان باسمي الشخصي</Link>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-primary">أضف إعلاناً جديداً</h1>

      {/* بانر صريح: بأي هوية وفي أي مجال يُنشر هذا الإعلان الآن — يقطع أي التباس/تداخل */}
      {active && (
        <div className={`rounded-xl border-2 p-3 text-sm ${publishingAsStore ? 'border-emerald-300 bg-emerald-50' : 'border-sky-300 bg-sky-50'}`}>
          <div className="font-extrabold">
            {publishingAsStore
              ? <>🏬 تنشر الآن داخل متجرك «{myStore?.name || active.name}» فقط</>
              : <>🟢 تنشر الآن في تربح (إعلانات عامة) باسم «{active.name}»</>}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            {publishingAsStore
              ? 'الإعلان يظهر لزوّار متجرك فقط، لا في قوائم تربح العامة — مستقلّ تماماً عن هويتك الشخصية.'
              : 'الإعلان يظهر في تربح للجميع باسم هذه الهوية — مستقلّ تماماً عن أي متجر.'}
          </div>
        </div>
      )}

      {/* اختيار الهوية: باسمي الشخصي أو باسم متجري — يمنع تداخل النشر بين الهويات */}
      {myStore && (
        <div className="rounded-2xl border-2 border-primary/20 bg-primary/5 p-3">
          <div className="mb-2 text-sm font-extrabold text-primary">🎭 أنشر باسم</div>
          <div className="grid grid-cols-2 gap-2">
            <Link href="/ads/new?dest=personal" className={`rounded-xl border-2 px-3 py-2.5 text-center text-sm font-bold ${!publishingAsStore ? 'border-primary bg-primary text-white' : 'border-primary/25 bg-white text-primary'}`}>
              👤 باسمي الشخصي (تربح)
            </Link>
            <Link href="/ads/new?dest=store" className={`rounded-xl border-2 px-3 py-2.5 text-center text-sm font-bold ${publishingAsStore ? 'border-primary bg-primary text-white' : 'border-primary/25 bg-white text-primary'}`}>
              🏬 باسم متجر «{myStore.name}»
            </Link>
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            {publishingAsStore
              ? 'سيظهر هذا الإعلان لزوّار متجرك باسم متجرك ورقمه — لا باسمك الشخصي.'
              : 'سيظهر هذا الإعلان في تربح باسمك الشخصي. اختر «باسم متجري» لنشره داخل متجرك بهويته.'}
          </p>
        </div>
      )}

      {access?.kind === 'subscribed' && (
        <p className="rounded-xl border border-emerald-300 bg-emerald-50 p-2.5 text-sm">👑 باقتك الحالية: <b>{access.pkg.name}</b></p>
      )}
      {access?.kind === 'free' && access.remaining > 0 && (
        <div className="rounded-2xl border-2 border-primary/25 bg-primary/5 p-3 text-sm">
          <div className="font-extrabold text-primary">🎁 أنت على الباقة المجانية</div>
          <p className="mt-1">المسموح: <b>{freeLabel}</b>. المتبقي لك الآن: <b>{access.remaining}</b> من <b>{access.plan.ads}</b>.</p>
          <p className="mt-1 text-xs text-muted-foreground">تريد إعلانات أكثر؟ <Link href="/packages" className="font-bold text-primary underline">اشترك في باقة</Link>.</p>
        </div>
      )}
      {postingBlocked && (
        <div role="alert" className="rounded-2xl border-2 border-red-400 bg-red-50 p-4 text-right text-sm text-red-900">
          <b className="block text-base">لا يمكنك إضافة إعلان الآن</b>
          {access?.kind === 'needsub' ? (
            <p className="mt-1 font-bold leading-6">إضافة الإعلانات في تربح تحتاج اشتراكاً في إحدى الباقات. اشترك ثم أضف إعلانك مباشرة.</p>
          ) : (
            <p className="mt-1 font-bold leading-6">
              الباقة المجانية تسمح بـ{freeLabel}، وقد استخدمتها كاملة.
              {' '}للنشر الآن اشترك في باقة.
            </p>
          )}
          {access?.kind === 'free' && access.nextAt && (
            <p className="mt-2 rounded-xl border-2 border-red-300 bg-white p-3 text-center leading-7 text-red-900">
              ⏳ باقي على إعلانك المجاني التالي: <FreeAdCountdown at={access.nextAt.getTime()} initial={remainingLabel(access.nextAt.getTime() - Date.now())} />
              <span className="block text-xs text-slate-600">يُفتح لك نموذج الإضافة تلقائياً {nextFreeAt}.</span>
            </p>
          )}
          <p className="mt-2 rounded-xl bg-white/80 p-2 text-slate-700">رصيدك الحالي: <b className="text-emerald-700">{balance.toFixed(2)} ر.س</b></p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href="/packages" className="rounded-lg bg-primary px-4 py-2 text-sm font-extrabold text-white">عرض الباقات والاشتراك</Link>
            <Link href="/account/wallet#topup" className="rounded-lg border-2 border-primary/40 bg-white px-4 py-2 text-sm font-extrabold text-primary">اشحن رصيدك</Link>
          </div>
        </div>
      )}

      {!publishingAsStore && quota && (
        <div className={`rounded-2xl border-2 p-3 text-sm ${quota.unlimited ? 'border-emerald-300 bg-emerald-50' : quota.remaining === 0 ? 'border-red-300 bg-red-50' : 'border-primary/25 bg-primary/5'}`}>
          <div className="font-extrabold text-primary">📊 رصيد إعلاناتك اليوم</div>
          {quota.unlimited
            ? <p className="mt-1">نشرت اليوم <b>{quota.used}</b> إعلاناً — باقتك لا تضع حداً يومياً.</p>
            : <p className="mt-1">المتاح لك اليوم: <b>{quota.remaining}</b> من <b>{quota.limit}</b> إعلاناً <span className="text-muted-foreground">(استخدمت {quota.used})</span>.</p>}
          <p className="mt-1 text-xs text-muted-foreground">الباقة المدفوعة تسمح بتكرار إعلانك ضمن هذا الرصيد؛ المجانية لا تسمح بتكرار الإعلان أو النص.</p>
        </div>
      )}

      {identityBlocked && (
        <div role="alert" className="rounded-xl border-2 border-red-400 bg-red-50 p-3 text-sm font-bold text-red-800">
          <b className="block text-base">لا يمكن النشر بهذه الهوية الآن</b>
          {identityBlockText}
          <span className="mt-2 flex flex-wrap gap-2">
            <Link href="/account/profiles#packages" className="rounded-lg bg-primary px-3 py-2 text-xs font-extrabold text-white">الاشتراك في باقة الهويات</Link>
            <Link href="/account/wallet#topup" className="rounded-lg border-2 border-primary/40 bg-white px-3 py-2 text-xs font-extrabold text-primary">اشحن رصيدك</Link>
          </span>
        </div>
      )}
      {!postingBlocked && <AdForm
        blockReason={identityBlockText}
        repeatGuard={await adRepeatGuardOn()}
        maxImages={await getAdMaxImages()}
        categoryConfig={await getCategoryFormConfig()}
        allowSchedule={allowSchedule}
        scheduleMaxDays={scheduleMaxDays}
        allowOldPrice={dealsOn}
        allowStock={stockOn && publishingAsStore}
        urgentOffer={urgentOffer}
        featuredOffer={featuredOffer}
        action={createAdAction}
        countries={countries}
        cities={cities}
        areas={areas}
        initial={{ phone: user?.phoneNumber ?? '', whatsapp: user?.phone_whatsapp ?? '' }}
        submitLabel="نشر الإعلان"
        error={error}
        categoryError={cmsg}
        dupLeft={left}
        dupId={dup}
        needPrice={price}
        needBal={bal}
        dest={publishingAsStore ? 'store' : undefined}
        identity={active ? { name: publishingAsStore ? (myStore?.name || active.name) : active.name, isStore: publishingAsStore } : undefined}
        limitMax={max}
        gapHours={hours}
        gapWait={wait}
        blockCat={cat}
        banned={banned === '1'}
      />}
    </div>
  );
}
