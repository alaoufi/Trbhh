import { AccessPage } from '@/components/access-boundary';
import { AccessBoundary } from '@/components/access-boundary';
import { requireAdminPage, readActorAccess } from '@/lib/access-control/guards';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRight, User, Phone, Mail, Save, KeyRound, ShieldCheck, Check, AlertTriangle, Megaphone, Calendar, Wallet, Plus, Minus, Ban, ShieldAlert, Bot, Trash2, Copy, Waves, Flag, ScrollText } from 'lucide-react';
import { prisma } from '@/lib/prisma';
import { toInt, timeAgo } from '@/lib/utils';

import { getBalance, listTxns } from '@/lib/wallet';
import { getModLog, DUP_LIMIT, CONTENT_STRIKE_LIMIT } from '@/lib/moderation';
import { getUserAdminLog } from '@/lib/audit';
import { redactAdminLog } from '@/lib/admin-audit-visibility';
import { CATEGORY_LABEL, type GuardCategory } from '@/lib/content-guard';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { updateUserAction, sendUserPasswordAction, setUserPasswordAction, adjustUserBalanceAction, grantIdentityGraceAction, unlinkMemberAccountAction, disposeMemberAccountAction, toggleDirectSaleApprovalAction, adjustMemberDepositAction } from '../../actions';
import { memberSaleExposure } from '@/lib/commerce/deposit';
import { getUserPackage } from '@/lib/packages';
import { ConfirmSubmit } from '@/components/confirm-submit';
import { getMemberIdentitySub } from '@/lib/identity-plans';
import { linkedAccounts } from '@/lib/account-links';
import { dispositionFor, inspectMemberDependencies } from '@/lib/member-disposition';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'بيانات العضو' };

const KIND_LABEL: Record<string, { label: string; icon: React.ElementType }> = {
  content: { label: 'محتوى ممنوع', icon: ShieldAlert },
  duplicate: { label: 'إعلان مكرر', icon: Copy },
  duplicate_cross: { label: 'مطابق لإعلان عضو آخر', icon: Copy },
  flood: { label: 'إغراق (نشر متسارع)', icon: Waves },
  limit: { label: 'تجاوز حدّ الباقة', icon: Ban },
  report: { label: 'إجراء بلاغ', icon: Flag },
  account: { label: 'حذف حساب', icon: Trash2 },
};

export default async function AdminUserDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string; sent?: string; error?: string; setpass?: string; bal?: string; idgrace?: string; gdays?: string; linked?: string; dsale?: string; created?: string; depositok?: string }> }) {
  const session = await requireAdminPage('/admin/users/[id]');
  const {keys} = await readActorAccess(session.uid);
  const { id } = await params;
  const { saved, sent, error, setpass, bal, linked, dsale, created, depositok, idgrace, gdays } = await searchParams;
  const uid = Number(id);
  const fmtDay = (iso: string | null) => (iso ? iso.slice(0, 10) : '—');
  // هويات العضو واشتراكها: تُحمَّل لمن يملك عرض المحافظ فقط (قسمها مالي)، وأي تعذّر يُعرض كقسم فارغ.
  const noIdSub = { featurePaid: false, active: true, paid: false, slots: 0, until: null as string | null, planName: null as string | null, exemptActive: false, exemptUntil: null as string | null };
  type IdProfile = { id: bigint; name: string | null; type: string; is_default: number; created_at: Date | null };
  let idSub = noIdSub;
  let idProfiles: IdProfile[] = [];
  if (keys.has('wallets:view') && Number.isSafeInteger(uid) && uid > 0) {
    try {
      [idSub, idProfiles] = await Promise.all([
        getMemberIdentitySub(uid),
        prisma.profiles.findMany({ where: { user_id: BigInt(uid) }, orderBy: { id: 'asc' }, take: 30, select: { id: true, name: true, type: true, is_default: true, created_at: true } }),
      ]);
    } catch { idSub = noIdSub; idProfiles = []; }
  }
  const [u, adsCount, balance, txns, modLog, rawAdminLog, strikes, dupRow, linkedMembers, dependencies, financialTotals] = await Promise.all([
    prisma.users.findUnique({ where: { id: BigInt(uid) } }).catch(() => null),
    keys.has('ads:view') ? prisma.ads.count({ where: { user_id: BigInt(uid) } }).catch(() => 0) : null,
    keys.has('wallets:view') ? getBalance(uid) : null,
    keys.has('wallets:view') ? listTxns(uid, 15) : [],
    keys.has('reports:view') ? getModLog(200, uid).catch(() => []) : [],
    keys.has('audit:view') ? getUserAdminLog(uid, 200).catch(() => []) : [],
    keys.has('reports:view') ? prisma.user_strikes.findMany({ where: { user_id: BigInt(uid) } }).catch(() => []) : [],
    keys.has('reports:view') ? prisma.dup_attempts.findUnique({ where: { user_id: BigInt(uid) } }).catch(() => null) : null,
    linkedAccounts(uid),
    keys.has('users:delete') ? inspectMemberDependencies(uid) : null,
    keys.has('wallets:view') ? Promise.all([
      prisma.wallet_txns.aggregate({ where: { user_id: BigInt(uid), amount: { lt: 0 }, reason: { not: 'admin_debit' } }, _sum: { amount: true } }),
      prisma.wallet_txns.aggregate({ where: { user_id: BigInt(uid), amount: { gt: 0 }, reason: 'topup' }, _sum: { amount: true } }),
      prisma.wallet_txns.aggregate({ where: { user_id: BigInt(uid), amount: { lt: 0 }, reason: { in: ['subscription', 'store_plus'] } }, _sum: { amount: true } }),
    ]) : null,
  ]);
  const adminLog = redactAdminLog(rawAdminLog, keys);
  if (!u) notFound();
  // باقة الإعلانات الفعّالة للعضو (اشتراكه المدفوع إن وُجد، وإلا الباقة الافتراضية)،
  // واشتراك متجره إن كان يملك متجراً — ليرى الإداري كل باقاته في مكان واحد.
  const pkg = keys.has('ads:view') ? await getUserPackage(uid).catch(() => null) : null;
  const store = keys.has('ads:view') ? await prisma.stores.findFirst({ where: { user_id: uid }, select: { store_name: true, sub_until: true, on_trial: true, sub_plan: true } }).catch(() => null) : null;
  // تأمين البيع المباشر: المسجَّل + المستخدَم (قيمة السلع المعروضة) — لعرضه في قسم البيع المباشر.
  const depositMinor = Number(u.sale_deposit_minor ?? 0n);
  const exposureMinor = await memberSaleExposure(uid).catch(() => 0);
  const sarM = (m: number) => (m / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const field = 'h-10 w-full rounded-lg border bg-background px-3 text-sm';
  const fmtDate = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('ar', { dateStyle: 'short', timeStyle: 'short' }).format(d); };

  // عدد مرات الحظر: آلي (mod_log) + يدوي من الإدارة (admin_log) — مصدران منفصلان لا تكرار بينهما
  const autoBanCount = modLog.filter((e) => e.action === 'banned').length;
  const manualBanCount = adminLog.filter((r) => r.action === 'حظر عضو').length;
  const banCount = autoBanCount + manualBanCount;

  // سجل موحّد زمنياً: أحداث الرصد الآلي + قرارات الإدارة اليدوية معاً
  type HistEvent = { id: string; at: string | null; kind: 'mod' | 'admin'; node: React.ReactNode };
  const modEvents: HistEvent[] = modLog.map((e) => {
    const k = KIND_LABEL[e.kind] || { label: e.kind, icon: ShieldAlert };
    const banned = e.action === 'banned';
    const adBanned = e.action === 'ad_banned';
    const accountDeleted = e.action === 'account_deleted';
    const terminal = banned || adBanned || accountDeleted;
    return {
      id: `m${e.id}`, at: e.createdAt, kind: 'mod',
      node: (
        <div key={`m${e.id}`} className={`rounded-lg border p-2.5 text-xs ${terminal ? 'border-red-200 bg-red-50/60' : 'border-border/60 bg-white'}`}>
          <div className="flex flex-wrap items-center gap-1.5">
            <k.icon className={`h-3.5 w-3.5 shrink-0 ${terminal ? 'text-red-600' : 'text-amber-600'}`} />
            <span className="font-bold text-primary">{k.label}</span>
            <span className="flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary"><Bot className="h-3 w-3" /> رصد آلي</span>
            {e.category && <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px]">{CATEGORY_LABEL[e.category as GuardCategory] || e.category}</span>}
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${banned ? 'bg-red-600 text-white' : terminal ? 'bg-destructive text-white' : 'bg-amber-200 text-amber-900'}`}>
              {banned ? 'حظر الحساب' : adBanned ? '🚫 حُذف الإعلان نهائياً' : accountDeleted ? '🗑️ حُذف الحساب' : e.action === 'charged' ? 'مسموح (باقة)' : 'رفض/منع'}
            </span>
            {banned && e.reviewedAt && <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">رُوجع</span>}
            <span className="mr-auto shrink-0 text-muted-foreground">{fmtDate(e.createdAt)}</span>
          </div>
          {(e.term || e.snippet) && <div className="mt-1 text-muted-foreground">{e.term && <>«{e.term}» </>}{e.snippet}</div>}
          {e.adId && <Link href={`/ads/${e.adId}#admin-tools`} className="mt-1 inline-block font-bold text-primary underline">عرض الإعلان المرتبط #{e.adId} ←</Link>}
        </div>
      ),
    };
  });
  const adminEvents: HistEvent[] = adminLog.map((r) => (
    {
      id: `a${r.id}`, at: r.at, kind: 'admin',
      node: (
        <div key={`a${r.id}`} className="rounded-lg border border-primary/15 bg-primary/5 p-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="font-bold text-primary">{r.action}</span>
            <span className="flex items-center gap-1 rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-bold text-muted-foreground">إجراء إداري</span>
            <span className="mr-auto shrink-0 text-muted-foreground">{fmtDate(r.at)}</span>
          </div>
          <div className="mt-1 text-muted-foreground">{r.note && <>«{r.note}» — </>}بواسطة: <b className="text-foreground/80">{r.adminName}</b></div>
        </div>
      ),
    }
  ));
  const timeline = [...modEvents, ...adminEvents].sort((a, b) => (b.at || '').localeCompare(a.at || ''));

  return (
    <div className="max-w-lg space-y-4">
      <div className="flex items-center gap-2">
        <AccessPage href="/admin/users"><Link href="/admin/users" className="rounded-lg p-2 hover:bg-secondary"><ArrowRight className="h-5 w-5" /></Link></AccessPage>
        <h1 className="flex items-center gap-2 text-xl font-extrabold text-primary"><User className="h-5 w-5" /> {u.name || u.userName || 'عضو'}</h1>
      </div>

      {saved === '1' && <Banner ok>تم حفظ التعديلات.</Banner>}
      {sent === '1' && <Banner ok>تم إرسال كلمة مرور جديدة للعضو عبر رسالة نصية.</Banner>}
      {setpass === '1' && <Banner ok>تم تعيين كلمة المرور. أبلغ العضو بها ليدخل.</Banner>}
      {created === '1' && <Banner ok>تم إنشاء العضو. يمكنه الدخول بجواله وكلمة المرور التي حددتها.</Banner>}
      {depositok === '1' && <Banner ok>تم تحديث تأمين رصيد البيع المباشر للعضو.</Banner>}
      {bal === '1' && <Banner ok>تم تحديث رصيد العضو.</Banner>}
      {idgrace && <Banner ok>تم الحفظ: مُنحت المهلة{/^\d+$/.test(gdays || '') ? ` (${gdays} يوماً)` : ''}، والعضو ينشر بهوياته الإضافية{/^\d{4}-\d{2}-\d{2}$/.test(idgrace) ? ` حتى ${idgrace}` : ''}.</Banner>}
      {linked === 'unlinked' && <Banner ok>تم فك الحساب من الدخول الموحّد فقط. بقيت الإعلانات والمحفظة والسجل كما هي.</Banner>}
      {error && <Banner>{decodeURIComponent(error)}</Banner>}

      {/* quick facts */}
      <div className="grid grid-cols-2 gap-2">
        <Fact icon={Megaphone} label="عدد الإعلانات" value={String(adsCount)} />
        <Fact icon={Calendar} label="تاريخ التسجيل" value={timeAgo(u.created_at)} />
        <div className="col-span-2 flex items-center gap-2">
          {u.ban === 'checked' ? <Badge variant="muted">محظور{u.ban_until ? ` حتى ${fmtDate(u.ban_until.toISOString())}` : ' نهائياً'}</Badge> : <Badge variant="trusted">نشط</Badge>}
          {u.trusted === 1 && <Badge variant="trusted">موثّق</Badge>}
          {u.direct_sale_approved === 1 && <Badge variant="special">بيع مباشر مفعّل</Badge>}
        </div>
      </div>

      {/* كل باقات واشتراكات العضو: باقة عدد الإعلانات (وحدودها) + اشتراك المتجر إن وُجد */}
      {pkg && <section className="space-y-3 rounded-2xl border-2 border-primary/15 bg-card p-4">
        <div className="text-sm font-extrabold text-primary">الباقات والاشتراكات</div>
        {/* باقة عدد الإعلانات */}
        <div className="space-y-2 rounded-xl border border-primary/10 bg-primary/5 p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold text-primary"><Megaphone className="h-4 w-4" /> باقة عدد الإعلانات
            <span className="rounded-full bg-primary/10 px-2 py-0.5 font-bold text-primary">{pkg.name}</span>
            {pkg.isDefault ? <Badge variant="muted">افتراضية (بلا اشتراك)</Badge> : pkg.price > 0 ? <Badge variant="special">مشترك مدفوع</Badge> : <Badge variant="muted">مجانية</Badge>}
            {pkg.tier && <Badge variant="special">{pkg.tier === 'gold' ? 'تميّز ذهبي' : 'تميّز فضي'}</Badge>}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Fact icon={Megaphone} label="إعلانات/اليوم" value={pkg.adsPerDay > 0 ? String(pkg.adsPerDay) : 'بلا حد'} />
            <Fact icon={Calendar} label="فارق بين الإعلانات" value={pkg.gapHours > 0 ? `${pkg.gapHours} ساعة` : 'بلا'} />
            <Fact icon={Calendar} label="مدة بقاء الإعلان" value={pkg.adDays > 0 ? `${pkg.adDays} يوم` : 'دائم'} />
          </div>
        </div>
        {/* اشتراك المتجر — إن كان العضو يملك متجراً */}
        {store && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-teal-200 bg-teal-50/60 p-3 text-xs font-bold text-teal-900">
          <ShieldCheck className="h-4 w-4" /> اشتراك المتجر
          <span className="rounded-full bg-teal-100 px-2 py-0.5 font-extrabold">{store.store_name || 'متجر'}</span>
          {store.on_trial === 1 && <Badge variant="muted">تجربة</Badge>}
          {store.sub_plan && <span className="rounded-full bg-white px-2 py-0.5">{store.sub_plan === 'monthly' ? 'شهري' : store.sub_plan === 'yearly' ? 'سنوي' : store.sub_plan === '6m' ? '٦ أشهر' : store.sub_plan}</span>}
          <span>{store.sub_until ? `حتى ${fmtDate(store.sub_until.toISOString())}` : 'بلا اشتراك مدفوع'}</span>
        </div>}
        <p className="text-xs text-muted-foreground">لتغيير باقة عدد الإعلانات أو إسناد اشتراك: صفحة «الأعضاء» ← صفّ هذا العضو ← قائمة «الباقة» والمدة. واشتراك المتجر يُدار من «إدارة المتاجر».</p>
      </section>}

      {/* تفعيل البيع المباشر لعضو موثوق — بضاعته تُنشر في الرئيسي بعد اعتماد سلعها */}
      <AccessBoundary module={'verifications'} action={'approve'}>
        <section className="space-y-2 rounded-2xl border-2 border-emerald-200 bg-emerald-50/60 p-4">
          <div className="text-sm font-extrabold text-emerald-900">البيع المباشر للعضو</div>
          {dsale === '1' && <p className="text-xs font-bold text-emerald-700">تم تفعيل البيع المباشر لهذا العضو.</p>}
          {dsale === '0' && <p className="text-xs font-bold text-amber-700">تم إيقاف البيع المباشر لهذا العضو.</p>}
          {error === 'nottrusted' && <p className="text-xs font-bold text-red-700">لا يُفعَّل البيع المباشر إلا لعضو موثّق.</p>}
          <p className="text-xs text-muted-foreground">يسمح لهذا العضو الموثوق بعرض سلعه للبيع المباشر (بسعر وشحن وعمولات محدّدة، بانتظار اعتماد كل سلعة). يتطلب أيضاً تفعيل المفتاح العام في «تجارة تربح».</p>
          <form action={toggleDirectSaleApprovalAction}>
            <input type="hidden" name="userId" value={uid} />
            <input type="hidden" name="on" value={u.direct_sale_approved === 1 ? '0' : '1'} />
            <button className={`rounded-lg px-3 py-2 text-xs font-bold text-white ${u.direct_sale_approved === 1 ? 'bg-amber-600' : 'bg-emerald-600'}`} disabled={u.trusted !== 1 && u.direct_sale_approved !== 1}>
              {u.direct_sale_approved === 1 ? 'إيقاف البيع المباشر' : 'تفعيل البيع المباشر'}
            </button>
            {u.trusted !== 1 && <span className="ms-2 text-xs text-red-700">(العضو غير موثّق)</span>}
          </form>

          {/* تأمين رصيد البيع المباشر — ضمانٌ يُعوَّض منه العميل عند الإخلال، ويحدّ قيمة السلع المعروضة */}
          <div className="mt-3 space-y-2 rounded-xl border border-emerald-300 bg-white/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-extrabold text-emerald-900">🛡️ تأمين رصيد البيع المباشر</div>
              <div className="flex flex-wrap gap-2 text-xs font-bold">
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-800">التأمين: {sarM(depositMinor)} ر.س</span>
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700">المستخدَم: {sarM(exposureMinor)} ر.س</span>
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-primary">المتاح: {sarM(Math.max(0, depositMinor - exposureMinor))} ر.س</span>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">أضِف مبلغاً للتأمين أو عيّن قيمته المطلقة. لا تُعرض سلع العضو ما لم يغطِّ التأمين قيمتها (السعر × المخزون).</p>
            <AccessBoundary module={'users'} action={'edit'}>
              <form action={adjustMemberDepositAction} className="flex flex-wrap items-end gap-2 text-xs">
                <input type="hidden" name="userId" value={uid} />
                <label className="flex flex-col gap-0.5">المبلغ (ر.س)<input name="amountSar" inputMode="decimal" required className="w-28 rounded border px-2 py-1" placeholder="مثال: 1000" /></label>
                <label className="flex flex-col gap-0.5">الإجراء
                  <select name="mode" className="rounded border px-2 py-1"><option value="add">إضافة</option><option value="set">تعيين قيمة</option></select>
                </label>
                <button className="rounded-md bg-emerald-700 px-3 py-1.5 font-bold text-white">حفظ التأمين</button>
              </form>
            </AccessBoundary>
          </div>
        </section>
      </AccessBoundary>

      <section className="space-y-3 rounded-2xl border-2 border-primary/15 bg-card p-4">
        <div className="flex items-center gap-2 text-sm font-extrabold text-primary"><User className="h-4 w-4" /> الحسابات الموحّدة</div>
        {linkedMembers.length === 0 ? <p className="text-xs text-muted-foreground">هذا الحساب غير مرتبط حالياً بحسابات أخرى.</p> : (
          <div className="space-y-2">
            {linkedMembers.map((member) => <div key={member.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-secondary/35 p-2 text-xs">
              <span><b>{member.name}</b> · #{member.id}{member.hasStore ? ` · متجر: ${member.storeName}` : ''}</span>
              {member.id !== uid && <AccessPage href={`/admin/users/${member.id}`}><Link href={`/admin/users/${member.id}`} className="font-bold text-primary underline">فتح الملف</Link></AccessPage>}
            </div>)}
            <AccessBoundary module={'security'} action={'manage_settings'}><form action={unlinkMemberAccountAction}><input type="hidden" name="userId" value={uid} /><ConfirmSubmit msg="فكّ ارتباط هذا الحساب من الدخول الموحد فقط؟ لن تُحذف الإعلانات ولا الرصيد ولا الرسائل." className="rounded-lg border border-amber-400 px-3 py-2 text-xs font-bold text-amber-800">فك الارتباط فقط</ConfirmSubmit></form></AccessBoundary>
          </div>
        )}
      </section>

      {(dependencies) && <section className="space-y-3 rounded-2xl border-2 border-amber-300 bg-amber-50/50 p-4">
        <div className="flex items-center gap-2 text-sm font-extrabold text-amber-900"><Trash2 className="h-4 w-4" /> فحص الأرشفة والحذف</div>
        <p className="text-xs font-bold text-amber-900">قبل أي إجراء يُعاد فحص الحقوق. الإعلانات، المتجر، الرصيد، عمليات الشحن أو الرسائل تمنع الحذف الدائم وتحفظ بالأرشفة.</p>
        <div className="grid grid-cols-2 gap-2 text-xs">
          {keys.has('ads:view') && <span>إعلانات: <b>{dependencies.advertisements}</b></span>}
          {keys.has('stores:view') && <span>متاجر: <b>{dependencies.stores}</b></span>}
          {keys.has('wallets:view') && <><span>رصيد محجوز/متاح: <b>{dependencies.balanceHalala / 100} ر.س</b></span><span>حركات المحفظة: <b>{dependencies.walletTransactions}</b></span></>}
          {keys.has('topups:view') && <span>طلبات الشحن: <b>{dependencies.topups}</b></span>}
          {keys.has('messages:view') && <span className="col-span-2">رسائل: <b>{dependencies.messages}</b></span>}
        </div>
        <p className="text-xs text-muted-foreground">تظهر تفاصيل المتعلقات بحسب صلاحيات عرض مصادرها. يظل فحص الحقوق كاملًا قبل الحذف أو الأرشفة.</p>
        {dispositionFor(dependencies) === 'archive' ? <AccessBoundary module={'users'} action={'delete'}><form action={disposeMemberAccountAction} className="space-y-2"><input type="hidden" name="userId" value={uid} /><input type="hidden" name="decision" value="archive" /><input type="hidden" name="confirmation" value="ARCHIVE" /><input name="reason" maxLength={300} required placeholder="سبب الأرشفة (إلزامي)" className={field} /><ConfirmSubmit msg="تأكيد أرشفة الحساب؟ سيختفي من الموقع ومن البحث، وتبقى جميع الحقوق والسجلات محفوظة." className="rounded-lg bg-amber-600 px-3 py-2 text-xs font-bold text-white">أرشفة آمنة وإخفاء الحساب</ConfirmSubmit></form></AccessBoundary> : <AccessBoundary module={'users'} action={'delete'}><form action={disposeMemberAccountAction} className="space-y-2"><input type="hidden" name="userId" value={uid} /><input type="hidden" name="decision" value="delete" /><input type="hidden" name="confirmation" value="DELETE" /><ConfirmSubmit msg="التأكيد الثاني: الحساب فارغ فعلاً. حذف الهوية نهائياً بعد فك الارتباط؟ لا يمكن التراجع." className="rounded-lg bg-destructive px-3 py-2 text-xs font-bold text-white">حذف الحساب الفارغ نهائياً</ConfirmSubmit></form></AccessBoundary>}
      </section>}

      {/* سجل المخالفات: عدد مرات الحظر + الإنذارات النشطة الآن — نظرة سريعة قبل السجل الكامل */}
      {(keys.has('reports:view') || keys.has('audit:view')) && <div className="space-y-3 rounded-2xl border-2 border-primary/15 bg-card p-4">
        <div className="flex items-center gap-2 text-sm font-extrabold text-primary"><ScrollText className="h-4 w-4" /> سجل المخالفات</div>
        <div className="grid grid-cols-2 gap-2">
          <Fact icon={Ban} label="مرات الحظر (آلي + يدوي)" value={String(banCount)} />
          <Fact icon={ShieldAlert} label="محاولات تكرار حالية" value={`${dupRow?.count ?? 0}/${DUP_LIMIT}`} />
        </div>
        {strikes.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {strikes.filter((s) => s.count > 0).map((s) => (
              <span key={s.kind} className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                {KIND_LABEL[s.kind]?.label || s.kind}: {s.count}/{CONTENT_STRIKE_LIMIT}
              </span>
            ))}
          </div>
        )}
        {timeline.length === 0 ? (
          <p className="rounded-lg bg-secondary/30 p-3 text-center text-xs text-muted-foreground">لا مخالفات ولا إجراءات إدارية مسجّلة لهذا العضو.</p>
        ) : (
          <details>
            <summary className="cursor-pointer text-xs font-bold text-primary">عرض السجل الكامل ({timeline.length}) ▾</summary>
            <div className="mt-2 max-h-96 space-y-1.5 overflow-y-auto">{timeline.map((e) => e.node)}</div>
          </details>
        )}
      </div>}

      {/* edit */}
      <AccessBoundary module={'users'} action={'edit'}><form action={updateUserAction} className="space-y-3 rounded-2xl border-2 border-primary/15 bg-card p-4">
        <div className="text-sm font-extrabold text-primary">تعديل البيانات</div>
        <input type="hidden" name="userId" value={uid} />
        <label className="block space-y-1"><span className="flex items-center gap-1 text-sm font-bold"><User className="h-4 w-4" /> الاسم</span><input name="name" defaultValue={u.name || ''} className={field} /></label>
        <label className="block space-y-1"><span className="flex items-center gap-1 text-sm font-bold"><Phone className="h-4 w-4" /> الجوال</span><input name="phoneNumber" defaultValue={u.phoneNumber || ''} dir="ltr" className={field} /></label>
        <label className="block space-y-1"><span className="flex items-center gap-1 text-sm font-bold"><Mail className="h-4 w-4" /> البريد</span><input name="email" defaultValue={u.email || ''} dir="ltr" className={field} /></label>
        <ConfirmSubmit msg="حفظ تعديلات بيانات هذا العضو (الاسم/الجوال/البريد)؟" className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90"><Save className="h-4 w-4" /> حفظ التعديلات</ConfirmSubmit>
      </form></AccessBoundary>

      {/* set password manually — works without SMS */}
      <AccessBoundary module={'security'} action={'manage_settings'}><form action={setUserPasswordAction} className="space-y-3 rounded-2xl border-2 border-primary/15 bg-card p-4">
        <input type="hidden" name="userId" value={uid} />
        <div className="flex items-center gap-2 text-sm font-extrabold text-primary"><KeyRound className="h-4 w-4" /> تعيين كلمة مرور يدوياً</div>
        <p className="text-xs font-bold text-muted-foreground">اكتب كلمة مرور جديدة للعضو مباشرة (بلا رسالة)، ثم أبلغه بها. يحلّ أي مشكلة دخول فوراً.</p>
        <input name="password" type="text" minLength={4} required placeholder="كلمة المرور الجديدة (4 خانات فأكثر)" className={field} />
        <ConfirmSubmit msg="تعيين كلمة المرور المكتوبة لهذا العضو؟ تحلّ محل كلمته الحالية فوراً." className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90"><Save className="h-4 w-4" /> تعيين كلمة المرور</ConfirmSubmit>
      </form></AccessBoundary>

      {/* send new password via SMS */}
      <AccessBoundary module={'security'} action={'manage_settings'}><form action={sendUserPasswordAction} className="space-y-3 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4">
        <input type="hidden" name="userId" value={uid} />
        <div className="flex items-center gap-2 text-sm font-extrabold text-amber-800"><KeyRound className="h-4 w-4" /> إرسال كلمة مرور جديدة</div>
        <p className="text-xs font-bold text-amber-800">يُنشئ كلمة مرور جديدة للعضو ويرسلها إلى جواله عبر رسالة نصية (يتطلّب ضبط بوابة الرسائل).</p>
        <ConfirmSubmit msg="إنشاء كلمة مرور جديدة وإرسالها لجوال العضو؟ تحلّ محل كلمته الحالية." className="inline-flex h-10 items-center gap-2 rounded-lg bg-amber-600 px-4 text-sm font-extrabold text-white hover:bg-amber-700"><KeyRound className="h-4 w-4" /> إرسال كلمة المرور</ConfirmSubmit>
      </form></AccessBoundary>

      {/* هويات العضو واشتراكها — عرض، ومهلة من الإدارة لهذا العضو وحده */}
      {(keys.has('wallets:view')) && <div id="identities" className="scroll-mt-24 space-y-3 rounded-2xl border-2 border-primary/15 bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-extrabold text-primary"><User className="h-4 w-4" /> هويات العضو</div>
          <span className={`rounded-full px-2.5 py-1 text-xs font-extrabold ${idSub.active ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'}`}>
            {!idSub.featurePaid ? 'الباقة غير مفعّلة — النشر بكل الهويات مجاني'
              : idSub.paid ? `اشتراك سارٍ حتى ${fmtDay(idSub.until)}${idSub.planName ? ` (${idSub.planName})` : ''}`
              : idSub.exemptActive ? `مهلة الإعفاء العامة حتى ${fmtDay(idSub.exemptUntil)}`
              : 'لا اشتراك ولا مهلة — النشر بالهويات الإضافية متوقف'}
          </span>
        </div>
        <ul className="divide-y rounded-lg border text-sm">
          {idProfiles.length === 0 && <li className="p-2 text-xs text-muted-foreground">لا هويات مسجلة لهذا العضو.</li>}
          {idProfiles.map((pr) => {
            const extra = pr.type === 'personal' && pr.is_default !== 1;
            return (
              <li key={String(pr.id)} className="flex flex-wrap items-center justify-between gap-2 p-2">
                <span className="font-bold">{pr.name || '—'}</span>
                <span className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded bg-muted px-1.5 py-0.5 font-bold">{pr.type === 'store' ? 'متجر' : pr.is_default === 1 ? 'الحساب الرئيسي' : 'هوية إضافية'}</span>
                  {pr.created_at && <span className="text-muted-foreground">أُنشئت {pr.created_at.toISOString().slice(0, 10)}</span>}
                  <span className={`rounded px-1.5 py-0.5 font-bold ${!extra || idSub.active ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>{!extra ? 'النشر بها لا يحتاج باقة الهويات' : idSub.active ? 'تنشر' : 'النشر بها متوقف'}</span>
                </span>
              </li>
            );
          })}
        </ul>
        {keys.has('wallets:edit') && idSub.featurePaid && (
          <form action={grantIdentityGraceAction} className="flex flex-wrap items-end gap-2 rounded-lg border border-amber-300 bg-amber-50/50 p-3">
            <input type="hidden" name="userId" value={uid} />
            <label className="block space-y-1">
              <span className="text-xs font-bold">منح مهلة لهذا العضو (أيام)</span>
              <input name="days" type="number" min={1} inputMode="numeric" required placeholder="مثال: 365" className="h-10 w-36 rounded-lg border border-primary/30 bg-white px-3 text-sm" />
            </label>
            <ConfirmSubmit msg="منح هذا العضو مهلة للنشر بهوياته الإضافية بلا خصم من رصيده؟" className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-sm font-extrabold text-white">منح المهلة</ConfirmSubmit>
            <span className="basis-full text-[11px] text-muted-foreground">اكتب أي عدد تريده من الأيام (365 = سنة). تُضاف إلى اشتراكه الساري إن وُجد، وإلا تبدأ من اليوم، وتاريخ النهاية يظهر أعلى هذا القسم بعد الحفظ. لا تُخصم من رصيده، ولا تغيّر أسعار الباقات ولا مهلة بقية الأعضاء. تُسجَّل في سجل الإدارة.</span>
          </form>
        )}
      </div>}

      {/* المحفظة / الرصيد */}
      {(keys.has('wallets:view')) && <div id="wallet" className="space-y-3 rounded-2xl border-2 border-primary/15 bg-card p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-extrabold text-primary"><Wallet className="h-4 w-4" /> رصيد العضو</div>
          <div className="text-lg font-extrabold text-primary">{balance} ر.س</div>
        </div>
        <div className="grid gap-2 text-sm sm:grid-cols-2">
          <span>الرصيد الكلي: <b>{u.balance} ر.س</b></span>
          <span>المحجوز: <b>{u.reserved} ر.س</b></span>
          <span>المتاح للإنفاق: <b>{Math.max(0, u.balance - u.reserved)} ر.س</b></span>
          <span>الشحن المسجل في المحفظة: <b>{financialTotals?.[1]._sum.amount ?? 0} ر.س</b></span>
          <span>إجمالي خصومات الخدمات (قبل الاسترداد): <b>{Math.abs(financialTotals?.[0]._sum.amount ?? 0)} ر.س</b></span>
          <span>خصومات اشتراكات المتاجر وPlus: <b>{Math.abs(financialTotals?.[2]._sum.amount ?? 0)} ر.س</b></span>
        </div>
        <p className="text-xs text-muted-foreground">الإجماليات من حركات المحفظة المحفوظة. لا تشمل المدفوعات للخدمات الخصومات الإدارية، ولا يدل الرصيد أو التجربة على دفع اشتراك. خصومات الاشتراك تخص جميع متاجر العضو؛ الحركات القديمة لا تحدد المتجر دائماً.</p>
        <AccessPage href="/admin/revenue?tab=wallets"><Link href={`/admin/revenue?tab=wallets&user=${uid}`} className="inline-flex rounded-lg border px-3 py-2 text-sm font-bold text-primary">فتح سجل المحفظة</Link></AccessPage>
        <form action={adjustUserBalanceAction} className="space-y-2">
          <input type="hidden" name="userId" value={uid} />
          <div className="flex gap-2">
            <input name="amount" type="number" min={1} required placeholder="المبلغ (ر.س)" className={`${field} flex-1`} />
            <input name="note" placeholder="ملاحظة (اختياري)" className={`${field} flex-1`} />
          </div>
          <div className="flex gap-2">
            {(keys.has('wallets:edit')) && <ConfirmSubmit msg="تأكيد شحن المبلغ المدخل لرصيد هذا العضو؟" name="kind" value="credit" className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-bold text-white hover:bg-emerald-700"><Plus className="h-4 w-4" /> شحن رصيد</ConfirmSubmit>}
            {(keys.has('wallets:refund')) && <ConfirmSubmit msg="تأكيد خصم المبلغ المدخل من رصيد هذا العضو؟" name="kind" value="debit" className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-red-500 px-3 py-2 text-sm font-bold text-white hover:bg-red-600"><Minus className="h-4 w-4" /> خصم</ConfirmSubmit>}
          </div>
        </form>
        {txns.length > 0 && (
          <div className="border-t border-primary/10 pt-2">
            <div className="mb-1 text-xs font-bold text-muted-foreground">آخر العمليات</div>
            <ul className="space-y-1">
              {txns.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate">{t.label}{t.note ? ` — ${t.note}` : ''}</span>
                  <span className={`shrink-0 font-bold ${t.amount > 0 ? 'text-emerald-600' : 'text-red-500'}`}>{t.amount > 0 ? '+' : ''}{t.amount}</span>
                  <span className="shrink-0 text-muted-foreground">{fmtDate(t.at)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>}

      <AccessPage href={`/admin/users/${uid}/permissions`}><Link href={`/admin/users/${uid}/permissions`} className="inline-flex items-center gap-1 rounded-lg border border-primary/30 px-3 py-2 text-sm font-bold text-primary hover:bg-accent">
        <ShieldCheck className="h-4 w-4" /> إدارة الصلاحيات
      </Link></AccessPage>
    </div>
  );
}

function Fact({ icon: Icon, label, value }: { icon: React.ElementType; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2 rounded-xl border-2 border-primary/15 bg-white p-3">
      <Icon className="h-5 w-5 text-primary" />
      <div><div className="text-sm font-extrabold text-primary">{value}</div><div className="text-[11px] font-bold text-muted-foreground">{label}</div></div>
    </div>
  );
}

function Banner({ children, ok }: { children: React.ReactNode; ok?: boolean }) {
  return (
    <div className={`flex items-center gap-2 rounded-lg border-2 p-3 text-sm font-bold ${ok ? 'border-green-300 bg-green-50 text-green-800' : 'border-red-300 bg-red-50 text-red-800'}`}>
      {ok ? <Check className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}<span>{children}</span>
    </div>
  );
}
