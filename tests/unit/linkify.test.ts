import { describe, expect, it } from 'vitest';
import { linkifyText } from '@/lib/linkify';

describe('linkifyText', () => {
  it('turns http(s) links into link parts and keeps the text around them', () => {
    const p = linkifyText('حمل التطبيق https://play.google.com/store/apps/details?id=com.jdatna.app للاندرويد');
    expect(p).toEqual([
      { type: 'text', value: 'حمل التطبيق ' },
      { type: 'link', href: 'https://play.google.com/store/apps/details?id=com.jdatna.app', label: 'https://play.google.com/store/apps/details?id=com.jdatna.app' },
      { type: 'text', value: ' للاندرويد' },
    ]);
  });
  it('drops trailing punctuation and handles www', () => {
    const p = linkifyText('موقعنا: www.example.com، وأيضاً https://jdtna.sa/.');
    expect(p.filter((x) => x.type === 'link')).toEqual([
      { type: 'link', href: 'https://www.example.com', label: 'www.example.com' },
      { type: 'link', href: 'https://jdtna.sa/', label: 'https://jdtna.sa/' },
    ]);
    expect(p[p.length - 1]).toEqual({ type: 'text', value: '.' });
  });
  it('shows arabic percent-encoded paths readable but keeps the real href', () => {
    const url = 'https://apps.apple.com/sa/app/%D8%A3%D9%83%D9%84%D8%A7%D8%AA/id6833382132?l=ar';
    const link = linkifyText(url)[0];
    expect(link).toMatchObject({ type: 'link', href: url });
    expect((link as { label: string }).label).toContain('أكلات');
  });
  it('never links other schemes or plain text', () => {
    expect(linkifyText('javascript:alert(1) و data:text/html,x و نص عادي 0500000000')).toEqual([{ type: 'text', value: 'javascript:alert(1) و data:text/html,x و نص عادي 0500000000' }]);
    expect(linkifyText('')).toEqual([]);
    expect(linkifyText('http://localhost')).toEqual([{ type: 'text', value: 'http://localhost' }]);
  });
  it('keeps the whole text when parts are joined back', () => {
    const t = 'أ https://a.sa/x?y=1&z=2 ب\nسطر https://b.com.';
    expect(linkifyText(t).map((p) => (p.type === 'text' ? p.value : p.href)).join('')).toBe(t);
  });
});
