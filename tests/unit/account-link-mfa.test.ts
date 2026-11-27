import { describe, expect, it, vi } from 'vitest';
vi.mock('@/data/schema-sync', () => ({ ensureSchema: async () => {} }));
vi.mock('@/lib/prisma', () => ({ prisma: { account_links: { findUnique: async () => ({ group_id: 1n }) } } }));
vi.mock('@/lib/login-core', () => ({ verifyLogin: async (_identifier: string, _password: string, factor: string) => factor === '654321' ? { ok: true, uid: 8, name: 'Linked' } : { ok: false, error: 'factor required' } }));
const feature = vi.hoisted(() => ({ on: true }));
vi.mock('@/lib/settings', () => ({ identitiesOn: async () => feature.on }));
import { verifyAndLinkOwn, linkedUserIds } from '@/lib/account-links';
describe('linking an MFA-enrolled account', () => {
  it('forwards the supplied factor to the shared login verifier', async () => {
    feature.on = true;
    expect(await verifyAndLinkOwn(7, 'member', 'correct password', '654321')).toEqual({ ok: true, name: 'Linked' });
  });
  it('refuses new links and treats every account as standalone when the feature is off', async () => {
    feature.on = false;
    expect(await verifyAndLinkOwn(7, 'member', 'correct password', '654321')).toEqual({ ok: false, error: 'off' });
    expect(await linkedUserIds(7)).toEqual([7]);
    feature.on = true;
  });
});
