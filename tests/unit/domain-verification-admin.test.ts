import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: new Map<string, string>(),
  allowed: true,
  logs: [] as string[][],
}));
class Redirect extends Error { constructor(public url: string) { super(`redirect:${url}`); } }

vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Redirect(url); } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/access-control/guards', () => ({
  requireAccess: vi.fn(async (module: string, action: string) => {
    if (module !== 'domain_verification' || action !== 'manage_settings' || !h.allowed) throw new Redirect('/account?access=denied');
    return { uid: 7 };
  }),
}));
vi.mock('@/lib/settings', () => ({
  SETTING_DOMAIN_VERIFICATION: 'domain_verification_code',
  getSetting: vi.fn(async (k: string, f = '') => h.store.get(k) ?? f),
  setSetting: vi.fn(async (k: string, v: string) => { h.store.set(k, v); }),
}));
vi.mock('@/lib/audit', () => ({ logAdmin: vi.fn(async (...a: unknown[]) => { h.logs.push(a.map(String)); }) }));

import { saveDomainVerificationAction } from '@/app/admin/domain-verification/actions';
import { DOMAIN_VERIFICATION_DEFAULT, parseDomainVerification } from '@/lib/domain-verification';
import { canAccessPage, permissionKeySet, MODULES, DEFAULT_ROLES } from '@/lib/access-control/catalog';

async function save(code: string): Promise<string> {
  const f = new FormData(); f.set('code', code);
  try { await saveDomainVerificationAction(f); } catch (e) { if (e instanceof Redirect) return e.url; throw e; }
  return '';
}
const KEY = 'domain_verification_code';

describe('صفحة إثبات ملكية النطاق في الإدارة', () => {
  beforeEach(() => { h.store.clear(); h.logs.length = 0; h.allowed = true; });

  it('بلا صلاحية: يُرفض ولا يُحفظ ولا يُسجَّل شيء', async () => {
    h.allowed = false;
    expect(await save('abc123-XYZ')).toBe('/account?access=denied');
    expect(h.store.has(KEY)).toBe(false);
    expect(h.logs).toEqual([]);
  });
  it('يحفظ الرمز المستخرج من الوسم ويسجّل العملية', async () => {
    expect(await save('<meta name="domain-verification" content="abc123-XYZ">')).toBe('/admin/domain-verification?saved=1');
    expect(h.store.get(KEY)).toBe('abc123-XYZ');
    expect(h.logs).toEqual([['7', 'رمز إثبات ملكية النطاق', 'حفظ', `الرمز: abc123-XYZ (السابق: ${DOMAIN_VERIFICATION_DEFAULT})`]]);
  });
  it('الرمز غير الصالح يُرفض ويبقى المحفوظ كما هو', async () => {
    h.store.set(KEY, 'abc123-XYZ');
    expect(await save('"><script>alert(1)</script>')).toBe('/admin/domain-verification?error=invalid');
    expect(h.store.get(KEY)).toBe('abc123-XYZ');
    expect(h.logs).toEqual([]);
  });
  it('النص الفارغ يحذف الرمز ويسجّل الحذف', async () => {
    h.store.set(KEY, 'abc123-XYZ');
    expect(await save('  ')).toBe('/admin/domain-verification?saved=deleted');
    expect(h.store.get(KEY)).toBe('');
    expect(h.logs).toEqual([['7', 'رمز إثبات ملكية النطاق', 'حذف', 'حُذف الرمز: abc123-XYZ']]);
  });
  it('الرمز الثابت صالح', () => {
    expect(parseDomainVerification(DOMAIN_VERIFICATION_DEFAULT)).toEqual({ ok: true, code: DOMAIN_VERIFICATION_DEFAULT });
  });
  it('الصلاحية مستقلة ومسجلة في الكتالوج', () => {
    expect(permissionKeySet.has('domain_verification:view')).toBe(true);
    expect(permissionKeySet.has('domain_verification:manage_settings')).toBe(true);
    expect(MODULES.find((m) => m.key === 'domain_verification')?.departmentId).toBe('integrations');
    expect(canAccessPage(new Set(['domain_verification:view']), '/admin/domain-verification')).toBe(true);
    expect(canAccessPage(new Set(['settings:view']), '/admin/domain-verification')).toBe(false);
    expect(DEFAULT_ROLES[0].permissions).toContain('domain_verification:manage_settings');
  });
});
