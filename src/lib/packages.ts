import 'server-only';
import { prisma } from './prisma';
import { ensureSchema } from '@/data/schema-sync';
import { getSetting, setSetting } from './settings';

export type Tier = 'gold' | 'silver' | '';

export type Package = {
  id: number;
  name: string;
  price: number;        // 0 => مجانية (free, no price shown)
  adsPerDay: number;    // 0 => unlimited
  gapHours: number;     // 0 => no waiting time between ads
  featuredSlots: number;// how many of the member's ads are pinned to the top (0 => none)
  featuredDays: number; // how many days each featured ad stays on top
  adDays: number;       // how long the member's regular ads stay visible (0 => unlimited)
  durationDays: number; // subscription duration when bought by the member
  tier: Tier;           // ذهبي / فضي — shows a gold/silver star on the member's ads
  isDefault: boolean;   // the free plan applied to members without a subscription
  sort: number;         // ranking / order of the package
  active: boolean;
};

/** Permissive fallback used when no package is configured/assigned — never blocks posting. */
export const FREE_FALLBACK: Package = {
  id: 0, name: 'مجانية', price: 0, adsPerDay: 0, gapHours: 0,
  featuredSlots: 0, featuredDays: 0, adDays: 0, durationDays: 30, tier: '', isDefault: true, sort: 0, active: true,
};

/** A paid, active subscription pays for its daily ad allowance, including
 * reposting the member's own identical listing. Anti-spam rules stay separate. */
export function canRepeatOwnAdWithPackage(pkg: Pick<Package, 'price' | 'isDefault'>): boolean {
  return pkg.price > 0 && !pkg.isDefault;
}

export function adQuota(limit: number, used: number): { limit: number; used: number; remaining: number | null; unlimited: boolean } {
  const safeLimit = Math.max(0, Math.floor(limit));
  const safeUsed = Math.max(0, Math.floor(used));
  return safeLimit === 0
    ? { limit: 0, used: safeUsed, remaining: null, unlimited: true }
    : { limit: safeLimit, used: safeUsed, remaining: Math.max(0, safeLimit - safeUsed), unlimited: false };
}

type Row = {
  id: number; name: string; price: unknown; ads_per_day: number; gap_hours: number;
  featured_slots: number; featured_days: number; ad_days?: number; duration_days?: number; tier: string; is_default: number; sort: number; active: number;
};

function toPackage(r: Row): Package {
  return {
    id: Number(r.id),
    name: r.name,
    price: Number(r.price) || 0,
    adsPerDay: Number(r.ads_per_day) || 0,
    gapHours: Number(r.gap_hours) || 0,
    featuredSlots: Number(r.featured_slots) || 0,
    featuredDays: Number(r.featured_days) || 0,
    adDays: Number(r.ad_days) || 0,
    durationDays: Math.max(1, Number(r.duration_days) || 30),
    tier: (r.tier === 'gold' || r.tier === 'silver' ? r.tier : '') as Tier,
    isDefault: r.is_default === 1,
    sort: Number(r.sort) || 0,
    active: r.active === 1,
  };
}

let ensured = false;
async function ensure() {
  if (ensured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS packages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      price DECIMAL(10,2) NOT NULL DEFAULT 0,
      ads_per_day INT NOT NULL DEFAULT 0,
      gap_hours INT NOT NULL DEFAULT 0,
      featured_slots INT NOT NULL DEFAULT 0,
      featured_days INT NOT NULL DEFAULT 0,
      tier VARCHAR(10) NOT NULL DEFAULT '',
      is_default TINYINT NOT NULL DEFAULT 0,
      sort INT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  const adDays = await prisma.$queryRawUnsafe<{ count: bigint }[]>(`SELECT COUNT(*) AS count FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'packages' AND column_name = 'ad_days'`);
  if (!adDays[0] || Number(adDays[0].count) === 0) await prisma.$executeRawUnsafe(`ALTER TABLE packages ADD COLUMN ad_days INT NOT NULL DEFAULT 0`);
  const durationDays = await prisma.$queryRawUnsafe<{ count: bigint }[]>(`SELECT COUNT(*) AS count FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'packages' AND column_name = 'duration_days'`);
  if (!durationDays[0] || Number(durationDays[0].count) === 0) await prisma.$executeRawUnsafe(`ALTER TABLE packages ADD COLUMN duration_days INT NOT NULL DEFAULT 30`);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS user_packages (
      user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
      package_id INT NOT NULL,
      expires_at DATETIME NULL,
      assigned_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS featured_ads (
      ad_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
      tier VARCHAR(10) NOT NULL DEFAULT '',
      until DATETIME NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  ensured = true;
}

export async function getPackages(onlyActive = false): Promise<Package[]> {
  await ensure();
  const rows = await prisma.$queryRawUnsafe<Row[]>(
    `SELECT * FROM packages ${onlyActive ? 'WHERE active = 1' : ''} ORDER BY sort ASC, price ASC, id ASC`,
  ).catch(() => []);
  return rows.map(toPackage);
}

export async function getPackage(id: number): Promise<Package | null> {
  await ensure();
  const rows = await prisma.$queryRawUnsafe<Row[]>(`SELECT * FROM packages WHERE id = ?`, id).catch(() => []);
  return rows[0] ? toPackage(rows[0]) : null;
}

export async function createPackage(p: Omit<Package, 'id'>) {
  await ensure();
  if (p.isDefault) await prisma.$executeRawUnsafe(`UPDATE packages SET is_default = 0`);
  await prisma.$executeRawUnsafe(
    `INSERT INTO packages (name, price, ads_per_day, gap_hours, featured_slots, featured_days, ad_days, duration_days, tier, is_default, sort, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    p.name, p.price, p.adsPerDay, p.gapHours, p.featuredSlots, p.featuredDays, p.adDays, p.durationDays, p.tier, p.isDefault ? 1 : 0, p.sort, p.active ? 1 : 0,
  );
}

export async function updatePackage(id: number, p: Omit<Package, 'id'>) {
  await ensure();
  if (p.isDefault) await prisma.$executeRawUnsafe(`UPDATE packages SET is_default = 0 WHERE id <> ?`, id);
  await prisma.$executeRawUnsafe(
    `UPDATE packages SET name = ?, price = ?, ads_per_day = ?, gap_hours = ?, featured_slots = ?, featured_days = ?, ad_days = ?, duration_days = ?, tier = ?, is_default = ?, sort = ?, active = ? WHERE id = ?`,
    p.name, p.price, p.adsPerDay, p.gapHours, p.featuredSlots, p.featuredDays, p.adDays, p.durationDays, p.tier, p.isDefault ? 1 : 0, p.sort, p.active ? 1 : 0, id,
  );
}

export async function deletePackage(id: number) {
  await ensure();
  await prisma.$executeRawUnsafe(`DELETE FROM packages WHERE id = ?`, id);
  await prisma.$executeRawUnsafe(`DELETE FROM user_packages WHERE package_id = ?`, id).catch(() => {});
}

export async function getDefaultPackage(): Promise<Package> {
  const list = await getPackages(true);
  return list.find((p) => p.isDefault) || list.find((p) => p.price === 0) || FREE_FALLBACK;
}

/* ───────── الباقة المجانية الافتراضية (لمن لا اشتراك له) ─────────
 * تُضبط من الإدارة ← الباقات: مفعّلة/غير مفعّلة، و«عدد» إعلانات كل «عدد» أيام.
 * غير مفعّلة = لا نشر في تربح إلا باشتراك في باقة مدفوعة. */
export const SETTING_FREE_PLAN_ON = 'free_plan_on';
export const SETTING_FREE_PLAN_ADS = 'free_plan_ads';
export const SETTING_FREE_PLAN_DAYS = 'free_plan_days';
export type FreePlan = { on: boolean; ads: number; days: number };
export const FREE_PLAN_DEFAULT: FreePlan = { on: true, ads: 1, days: 2 };

export function clampFreePlan(on: boolean, ads: unknown, days: unknown): FreePlan {
  const n = (v: unknown, d: number, max: number) => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x >= 1 ? Math.min(max, x) : d; };
  return { on, ads: n(ads, FREE_PLAN_DEFAULT.ads, 1000), days: n(days, FREE_PLAN_DEFAULT.days, 365) };
}

export async function getFreePlan(): Promise<FreePlan> {
  const [on, ads, days] = await Promise.all([
    getSetting(SETTING_FREE_PLAN_ON, FREE_PLAN_DEFAULT.on ? '1' : '0'),
    getSetting(SETTING_FREE_PLAN_ADS, String(FREE_PLAN_DEFAULT.ads)),
    getSetting(SETTING_FREE_PLAN_DAYS, String(FREE_PLAN_DEFAULT.days)),
  ]);
  return clampFreePlan(on === '1', ads, days);
}

export async function saveFreePlan(plan: FreePlan): Promise<void> {
  const p = clampFreePlan(plan.on, plan.ads, plan.days);
  await setSetting(SETTING_FREE_PLAN_ON, p.on ? '1' : '0');
  await setSetting(SETTING_FREE_PLAN_ADS, String(p.ads));
  await setSetting(SETTING_FREE_PLAN_DAYS, String(p.days));
}

/** نص القاعدة كما يُعرض للعضو: «إعلان واحد كل يومين (48 ساعة)». */
export function freePlanLabel(plan: Pick<FreePlan, 'ads' | 'days'>): string {
  const ads = plan.ads === 1 ? 'إعلان واحد' : plan.ads === 2 ? 'إعلانان' : `${plan.ads} إعلانات`;
  const days = plan.days === 1 ? 'يوم' : plan.days === 2 ? 'يومين' : `${plan.days} أيام`;
  return `${ads} كل ${days} (${plan.days * 24} ساعة)`;
}

/** نافذة منزلقة: «ads» إعلاناً خلال آخر «days» يوماً. nextAt = متى يُتاح الإعلان التالي إن استُنفد العدد. */
export function freePlanUsage(plan: Pick<FreePlan, 'ads' | 'days'>, publishedAt: Date[], now = new Date()): { used: number; remaining: number; nextAt: Date | null } {
  const windowMs = plan.days * 86400000;
  const recent = publishedAt.map((d) => d.getTime()).filter((t) => t > now.getTime() - windowMs && t <= now.getTime()).sort((a, b) => b - a);
  const remaining = Math.max(0, plan.ads - recent.length);
  // يُتاح مكان حين يخرج من النافذة الإعلان رقم «ads» من الأحدث.
  return { used: recent.length, remaining, nextAt: remaining > 0 ? null : new Date(recent[plan.ads - 1] + windowMs) };
}

async function activeSubscriptionPackage(userId: number): Promise<Package | null> {
  await ensure();
  const rows = await prisma.$queryRawUnsafe<{ package_id: number; expires_at: Date | null }[]>(
    `SELECT package_id, expires_at FROM user_packages WHERE user_id = ?`, userId,
  ).catch(() => []);
  const sub = rows[0];
  if (sub && (!sub.expires_at || new Date(sub.expires_at).getTime() > Date.now())) {
    const p = await getPackage(sub.package_id);
    if (p && p.active) return p;
  }
  return null;
}

export type PostingAccess =
  | { kind: 'staff' }
  | { kind: 'subscribed'; pkg: Package }
  | { kind: 'free'; plan: FreePlan; used: number; remaining: number; nextAt: Date | null }
  | { kind: 'needsub' };

/**
 * هل يحق للعضو نشر إعلان في تربح الآن؟ مشترك بباقة (مدفوعة أو ممنوحة من الإدارة) ⇒ حدود باقته.
 * بلا اشتراك ⇒ الباقة المجانية إن كانت مفعّلة، وإلا لا نشر حتى يشترك. المشرف لا يُقيَّد.
 * لا يخص النشر داخل المتجر (يحكمه اشتراك المتجر).
 */
export async function getPostingAccess(userId: number): Promise<PostingAccess> {
  const pkg = await activeSubscriptionPackage(userId);
  if (pkg) return { kind: 'subscribed', pkg };
  const user = await prisma.users.findUnique({ where: { id: BigInt(userId) }, select: { is_admin: true } }).catch(() => null);
  if (Number(user?.is_admin) === 1) return { kind: 'staff' };
  const plan = await getFreePlan();
  if (!plan.on) return { kind: 'needsub' };
  await ensureSchema();
  const since = new Date(Date.now() - plan.days * 86400000);
  const rows = await prisma.ad_publish_log.findMany({
    where: { user_id: BigInt(userId), created_at: { gt: since } }, select: { created_at: true }, orderBy: { created_at: 'desc' }, take: 1000,
  });
  const usage = freePlanUsage(plan, rows.map((r) => r.created_at).filter((d): d is Date => !!d));
  return { kind: 'free', plan, ...usage };
}

/**
 * The effective package for a member: their active subscription. Without one the
 * member is on the free plan, whose only limit is the «N ads per D days» rule in
 * getPostingAccess — a paid package marked default no longer lends its perks for free.
 * Ad lifetime still follows the default package so existing ads keep their visibility.
 */
export async function getUserPackage(userId: number): Promise<Package> {
  const sub = await activeSubscriptionPackage(userId);
  if (sub) return sub;
  const def = await getDefaultPackage();
  return { ...FREE_FALLBACK, adDays: def.adDays, durationDays: def.durationDays };
}

/** Bulk map of user_id -> assigned package_id (for the admin list). */
export async function getUserPackageMap(userIds: number[]): Promise<Map<number, number>> {
  await ensure();
  const map = new Map<number, number>();
  if (!userIds.length) return map;
  const rows = await prisma.$queryRawUnsafe<{ user_id: bigint; package_id: number }[]>(
    `SELECT user_id, package_id FROM user_packages WHERE user_id IN (${userIds.map(() => '?').join(',')})`,
    ...userIds,
  ).catch(() => []);
  for (const r of rows) map.set(Number(r.user_id), Number(r.package_id));
  return map;
}

export type AdMeta = { tier: Tier; adDays: number };
/** Batch: effective package tier + ad lifetime for many ad owners (for card rendering). */
export async function getUsersAdMeta(userIds: number[]): Promise<Map<number, AdMeta>> {
  await ensure();
  const map = new Map<number, AdMeta>();
  const ids = [...new Set(userIds.filter(Boolean))];
  const def = await getDefaultPackage().catch(() => FREE_FALLBACK);
  const defMeta: AdMeta = { tier: def.tier, adDays: def.adDays };
  if (!ids.length) return map;
  // active packages keyed by id
  const pkgs = await getPackages(true).catch(() => []);
  const pkgById = new Map(pkgs.map((p) => [p.id, p]));
  const subs = await prisma.$queryRawUnsafe<{ user_id: bigint; package_id: number; expires_at: Date | null }[]>(
    `SELECT user_id, package_id, expires_at FROM user_packages WHERE user_id IN (${ids.map(() => '?').join(',')})`,
    ...ids,
  ).catch(() => []);
  const subByUser = new Map<number, { package_id: number; expires_at: Date | null }>();
  for (const s of subs) subByUser.set(Number(s.user_id), { package_id: Number(s.package_id), expires_at: s.expires_at });
  for (const uid of ids) {
    const sub = subByUser.get(uid);
    const active = sub && (!sub.expires_at || new Date(sub.expires_at).getTime() > Date.now());
    const p = active ? pkgById.get(sub!.package_id) : undefined;
    map.set(uid, p ? { tier: p.tier, adDays: p.adDays } : defMeta);
  }
  return map;
}

export async function assignUserPackage(userId: number, packageId: number | 0, days?: number) {
  await ensure();
  if (!packageId) {
    await prisma.$executeRawUnsafe(`DELETE FROM user_packages WHERE user_id = ?`, userId);
    return;
  }
  const expires = days && days > 0 ? new Date(Date.now() + days * 86400000) : null;
  await prisma.$executeRawUnsafe(
    `INSERT INTO user_packages (user_id, package_id, expires_at) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE package_id = VALUES(package_id), expires_at = VALUES(expires_at), assigned_at = CURRENT_TIMESTAMP`,
    userId, packageId, expires,
  );
}

/** Subscription purchases extend an existing active package rather than removing paid time. */
export function packagePurchaseExpiry(days: number, currentExpiry: Date | null, now = new Date()): Date {
  const safeDays = Math.max(1, Math.floor(days || 30));
  const start = currentExpiry && currentExpiry.getTime() > now.getTime() ? currentExpiry : now;
  return new Date(start.getTime() + safeDays * 86400000);
}

/** Debit and activate a member package in one database transaction. */
export async function buyMemberPackage(userId: number, packageId: number): Promise<{ ok: boolean; balance: number; reason?: 'invalid' | 'insufficient' }> {
  await ensure();
  try {
    return await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRawUnsafe<Row[]>(`SELECT * FROM packages WHERE id = ? AND active = 1 LIMIT 1`, packageId);
      const p = rows[0] ? toPackage(rows[0]) : null;
      if (!p || p.price <= 0) return { ok: false, balance: 0, reason: 'invalid' as const };
      const price = Math.round(p.price);
      const affected = await tx.$executeRawUnsafe(`UPDATE users SET balance = balance - ? WHERE id = ? AND balance - ? >= reserved`, price, userId, price);
      if (!affected) {
        const member = await tx.users.findUnique({ where: { id: BigInt(userId) }, select: { balance: true } });
        return { ok: false, balance: member?.balance ?? 0, reason: 'insufficient' as const };
      }
      const member = await tx.users.findUnique({ where: { id: BigInt(userId) }, select: { balance: true } });
      const old = await tx.$queryRawUnsafe<{ expires_at: Date | null }[]>(`SELECT expires_at FROM user_packages WHERE user_id = ? LIMIT 1`, userId);
      const expiry = packagePurchaseExpiry(p.durationDays, old[0]?.expires_at || null);
      await tx.$executeRawUnsafe(`INSERT INTO user_packages (user_id, package_id, expires_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE package_id = VALUES(package_id), expires_at = VALUES(expires_at), assigned_at = CURRENT_TIMESTAMP`, userId, packageId, expiry);
      await tx.wallet_txns.create({ data: { user_id: BigInt(userId), amount: -price, balance_after: member?.balance ?? 0, reason: 'subscription', note: `اشتراك باقة ${p.name} لمدة ${p.durationDays} يوم` } });
      return { ok: true, balance: member?.balance ?? 0 };
    });
  } catch { return { ok: false, balance: 0, reason: 'invalid' }; }
}

/** Un-feature ads whose spotlight period elapsed. Call before reading featured ads. */
export async function sweepExpiredFeatured() {
  await ensure();
  const expired = await prisma.$queryRawUnsafe<{ ad_id: bigint }[]>(
    `SELECT ad_id FROM featured_ads WHERE until <= NOW()`,
  ).catch(() => []);
  if (!expired.length) return;
  for (const e of expired) {
    await prisma.ads.update({ where: { id: BigInt(e.ad_id) }, data: { adsSpecial: 'no' } }).catch(() => {});
  }
  await prisma.$executeRawUnsafe(`DELETE FROM featured_ads WHERE until <= NOW()`).catch(() => {});
}

/** tier ranking map for currently-featured ads (gold ranks above silver). */
export async function getFeaturedTierMap(adIds: number[]): Promise<Map<number, Tier>> {
  await ensure();
  const map = new Map<number, Tier>();
  if (!adIds.length) return map;
  const rows = await prisma.$queryRawUnsafe<{ ad_id: bigint; tier: string }[]>(
    `SELECT ad_id, tier FROM featured_ads WHERE ad_id IN (${adIds.map(() => '?').join(',')})`,
    ...adIds,
  ).catch(() => []);
  for (const r of rows) map.set(Number(r.ad_id), (r.tier === 'gold' || r.tier === 'silver' ? r.tier : '') as Tier);
  return map;
}

/**
 * Apply a member's featured (تميز) package to a freshly-created ad: pin it to the
 * top for `featuredDays` days if they still have free featured slots in their plan.
 */
export async function applyFeaturedToNewAd(userId: number, adId: bigint, pkg: Package) {
  if (!pkg.featuredSlots || !pkg.featuredDays) return;
  await ensure();
  await sweepExpiredFeatured();
  // how many of this member's ads are currently featured?
  const active = await prisma.$queryRawUnsafe<{ c: bigint }[]>(
    `SELECT COUNT(*) AS c FROM featured_ads f JOIN ads a ON a.id = f.ad_id WHERE a.user_id = ? AND f.until > NOW()`,
    userId,
  ).catch(() => [{ c: BigInt(0) }]);
  if (Number(active[0]?.c || 0) >= pkg.featuredSlots) return;
  const until = new Date(Date.now() + pkg.featuredDays * 86400000);
  await prisma.ads.update({ where: { id: adId }, data: { adsSpecial: 'checked' } }).catch(() => {});
  await prisma.$executeRawUnsafe(
    `INSERT INTO featured_ads (ad_id, tier, until) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE tier = VALUES(tier), until = VALUES(until)`,
    adId, pkg.tier, until,
  );
}

/** يُنادى فور نجاح نشر إعلان — سجل ثابت لا يتأثر بحذف الإعلان لاحقاً، حتى لا
 *  يُعيد الحذف ثم النشر ضبط العداد اليومي والفاصل الزمني إلى الصفر. */
export async function logAdPublish(userId: number): Promise<void> {
  await ensureSchema();
  await prisma.ad_publish_log.create({ data: { user_id: BigInt(userId) } }).catch(() => {});
}

/** Count of a member's ads posted since local midnight (for the daily cap). */
export async function countAdsToday(userId: number): Promise<number> {
  await ensureSchema();
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  return prisma.ad_publish_log.count({ where: { user_id: BigInt(userId), created_at: { gte: dayStart } } }).catch(() => 0);
}

/** Timestamp of the member's most recent ad (for the gap-hours rule). */
export async function lastAdAt(userId: number): Promise<Date | null> {
  await ensureSchema();
  const row = await prisma.ad_publish_log.findFirst({
    where: { user_id: BigInt(userId), created_at: { not: null } },
    orderBy: { created_at: 'desc' },
    select: { created_at: true },
  }).catch(() => null);
  return row?.created_at ?? null;
}
