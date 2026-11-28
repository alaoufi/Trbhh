import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('@/lib/prisma', () => ({ prisma: {} }));
vi.mock('@/data/schema-sync', () => ({ ensureSchema: vi.fn() }));
import { attemptOutcome, redirectTarget } from '@/lib/ad-attempts';

const redir = (url: string) => Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url};307;` });

describe('ad attempt outcome', () => {
  it('reads the redirect target, including urls with semicolons', () => {
    expect(redirectTarget(redir('/?published=12'))).toBe('/?published=12');
    expect(redirectTarget(redir('/ads/new?error=gap&hours=2;x'))).toBe('/ads/new?error=gap&hours=2;x');
    expect(redirectTarget(new Error('boom'))).toBeNull();
    expect(redirectTarget(null)).toBeNull();
  });
  it('names each result', () => {
    expect(attemptOutcome('/?published=12')).toBe('published');
    expect(attemptOutcome('/companies/1?added=1')).toBe('published');
    expect(attemptOutcome('/ads/55?published=1&urgent=1')).toBe('published');
    expect(attemptOutcome('/store?added=pending')).toBe('pending-approval');
    expect(attemptOutcome('/account/ads?pending=1')).toBe('pending-approval');
    expect(attemptOutcome('/account/ads?scheduled=1')).toBe('scheduled');
    expect(attemptOutcome('/ads/new?error=limit&max=3')).toBe('rejected:limit');
    expect(attemptOutcome('/store?error=suspended')).toBe('rejected:suspended');
    expect(attemptOutcome('/ads/new?error=category&cmsg=' + encodeURIComponent('الحقل مطلوب: المساحة'))).toBe('rejected:category: الحقل مطلوب: المساحة');
    expect(attemptOutcome('/store?sub=expired&from=ad#sub')).toBe('rejected:store-sub-expired');
    expect(attemptOutcome('/account/profiles?idexpired=1#packages')).toBe('rejected:identity-expired');
    expect(attemptOutcome('/login')).toBe('rejected:not-signed-in');
    expect(attemptOutcome('/somewhere')).toBe('redirect:/somewhere');
  });
  it('keeps the message of a real error', () => {
    expect(attemptOutcome(null, new Error('Unexpected end of form'))).toBe('error:Unexpected end of form');
  });
});
