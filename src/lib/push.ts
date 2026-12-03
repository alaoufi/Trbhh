import 'server-only';
import { prisma } from './prisma';
import { ensureSchema } from '@/data/schema-sync';
import { getSetting, getSettingBool, setSetting } from './settings';
import { sendApnsToUser } from './apns';
import { primaryOrigin } from './public-origin';

const ensure = ensureSchema;

/** جهة الاتصال في VAPID: رابط الموقع المعتمد (لا بريد على أي من النطاقين). */
const VAPID_SUBJECT = primaryOrigin;

/** مفتاح تفعيل التنبيهات الفورية — من لوحة التحكم ← الإعدادات. */
export const SETTING_PUSH_ON = 'push_on';

export async function pushEnabled(): Promise<boolean> {
  return getSettingBool(SETTING_PUSH_ON, false);
}

/** مفاتيح VAPID تُولَّد مرة واحدة وتُحفظ في الإعدادات — لا حاجة لمتغيرات بيئة. */
async function getVapid(): Promise<{ publicKey: string; privateKey: string }> {
  const [pub, priv] = await Promise.all([getSetting('vapid_public', ''), getSetting('vapid_private', '')]);
  if (pub && priv) return { publicKey: pub, privateKey: priv };
  const webpush = (await import('web-push')).default;
  const keys = webpush.generateVAPIDKeys();
  await setSetting('vapid_public', keys.publicKey);
  await setSetting('vapid_private', keys.privateKey);
  return keys;
}

export async function getPushPublicKey(): Promise<string> {
  return (await getVapid()).publicKey;
}

/** حفظ اشتراك جهاز (مرة لكل endpoint). */
export async function savePushSub(userId: number, sub: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<boolean> {
  await ensure();
  const endpoint = String(sub.endpoint || '');
  if (!Number.isSafeInteger(userId)||userId<=0||!endpoint||endpoint.length>500||!sub.keys?.p256dh||!sub.keys?.auth) return false;
  const p256dh=String(sub.keys.p256dh),auth=String(sub.keys.auth);
  if(p256dh.length>255||auth.length>120)return false;
  // The legacy endpoint index is not unique. Serializable + locking reads
  // prevent concurrent first registrations from attaching one device to two users.
  return prisma.$transaction(async tx=>{
    const existing=await tx.$queryRaw<{id:bigint;user_id:bigint}[]>`SELECT id,user_id FROM push_subs WHERE BINARY endpoint=${endpoint} FOR UPDATE`;
    if(existing.some(row=>row.user_id!==BigInt(userId)))return false;
    if(existing.length)await tx.$executeRaw`UPDATE push_subs SET p256dh=${p256dh},auth=${auth} WHERE user_id=${userId} AND BINARY endpoint=${endpoint}`;
    else await tx.push_subs.create({data:{user_id:BigInt(userId),endpoint,p256dh,auth}});
    return true;
  },{isolationLevel:'Serializable',maxWait:5000,timeout:10000});
}

export async function deletePushSub(userId:number,endpoint: string): Promise<void> {
  await ensure();
  if (!Number.isSafeInteger(userId)||userId<=0||!endpoint||endpoint.length>500) return;
  await prisma.$executeRaw`DELETE FROM push_subs WHERE user_id=${userId} AND BINARY endpoint=${endpoint}`;
}

export async function hasPushSub(userId: number): Promise<boolean> {
  await ensure();
  const n = await prisma.push_subs.count({ where: { user_id: BigInt(userId) } }).catch(() => 0);
  return n > 0;
}

/** تنبيه تجريبي للعضو نفسه لتشخيص السلسلة — يُرجع تفاصيل النتيجة (لا يتجاهل بصمت).
 *  subs=0 → الجهاز غير مشترك · sent>0 → وصل الطلب لخدمة الدفع · failed مع أسباب. */
export async function sendTestPush(userId: number): Promise<{ enabled: boolean; subs: number; sent: number; failed: number; error?: string }> {
  const enabled = await pushEnabled();
  if (!enabled) return { enabled: false, subs: 0, sent: 0, failed: 0 };
  const [web, ios] = await Promise.all([
    sendTestWebPush(userId),
    sendApnsToUser(userId, { title: 'تجربة تنبيه ✓', body: 'التنبيهات الفورية تعمل على هذا الجهاز.', url: '/notifications' }),
  ]);
  const error = web.error || ios.error;
  return { enabled: true, subs: web.subs + ios.devices, sent: web.sent + ios.sent, failed: web.failed + ios.failed, ...(error ? { error } : {}) };
}

async function sendTestWebPush(userId: number): Promise<{ enabled: boolean; subs: number; sent: number; failed: number; error?: string }> {
  await ensure();
  const subs = await prisma.push_subs.findMany({ where: { user_id: BigInt(userId) }, take: 8 }).catch(() => []);
  if (!subs.length) return { enabled: true, subs: 0, sent: 0, failed: 0 };
  try {
    const webpush = (await import('web-push')).default;
    const { publicKey, privateKey } = await getVapid();
    webpush.setVapidDetails(VAPID_SUBJECT, publicKey, privateKey);
    const data = JSON.stringify({ title: 'تجربة تنبيه ✓', body: 'التنبيهات الفورية تعمل على هذا الجهاز.', url: '/notifications' });
    let sent = 0, failed = 0;
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, data, { TTL: 3600 });
        sent += 1;
      } catch (e) {
        failed += 1;
        const code = (e as { statusCode?: number })?.statusCode;
        if (code === 404 || code === 410) await prisma.push_subs.delete({ where: { id: s.id } }).catch(() => {}); // اشتراك ميّت يُنظَّف
      }
    }));
    return { enabled: true, subs: subs.length, sent, failed };
  } catch (e) {
    return { enabled: true, subs: subs.length, sent: 0, failed: subs.length, error: (e as Error)?.message?.slice(0, 120) };
  }
}

/** إرسال تنبيه فوري لكل أجهزة عضو — يتجاهل بصمت عند التعطيل أو غياب الاشتراكات. */
export async function sendPushToUser(userId: number, payload: { title: string; body: string; url?: string }): Promise<void> {
  try {
    if (!(await pushEnabled())) return;
    // تطبيق iPhone: يُرسل بالتوازي مع المتصفح ولا يُنتظر، ولا يرمي.
    void sendApnsToUser(userId, payload);
    await ensure();
    const subs = await prisma.push_subs.findMany({ where: { user_id: BigInt(userId) }, take: 8 }).catch(() => []);
    if (!subs.length) return;
    const webpush = (await import('web-push')).default;
    const { publicKey, privateKey } = await getVapid();
    webpush.setVapidDetails(VAPID_SUBJECT, publicKey, privateKey);
    const data = JSON.stringify({ title: payload.title.slice(0, 80), body: payload.body.slice(0, 160), url: payload.url || '/' });
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, data, { TTL: 86400 });
      } catch (e) {
        const code = (e as { statusCode?: number })?.statusCode;
        if (code === 404 || code === 410) await prisma.push_subs.delete({ where: { id: s.id } }).catch(() => {}); // اشتراك ميّت
      }
    }));
  } catch { /* لا يُفشل التنبيه أي عملية أساسية */ }
}
