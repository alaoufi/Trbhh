/**
 * يقسم نص الإعلان إلى أجزاء نصية وروابط، ليُعرض الرابط قابلاً للضغط.
 * روابط http و https فقط (وما يبدأ بـ www.)، فلا يتحول أي نص آخر إلى رابط (لا javascript: ولا غيره).
 */
export type TextPart = { type: 'text'; value: string } | { type: 'link'; href: string; label: string };

const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
// علامات ترقيم تلتصق بآخر الرابط في الكتابة وليست منه
const TRAILING = /[.,;:!?،؛؟)\]}»"']+$/;

/** نص الرابط الظاهر: يُفك ترميز الحروف العربية (%D8…) ليُقرأ، ويُختصر الطويل. */
function displayLabel(url: string): string {
  let out = url;
  try { out = decodeURI(url); } catch { /* ترميز ناقص: يُعرض كما هو */ }
  return out.length > 70 ? `${out.slice(0, 67)}…` : out;
}

export function linkifyText(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of (text || '').matchAll(URL_RE)) {
    const start = m.index ?? 0;
    let raw = m[0];
    const trail = raw.match(TRAILING)?.[0] || '';
    if (trail) raw = raw.slice(0, -trail.length);
    const href = /^www\./i.test(raw) ? `https://${raw}` : raw;
    let ok = false;
    try { const u = new URL(href); ok = (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.'); } catch { ok = false; }
    if (!ok) continue;
    if (start > last) parts.push({ type: 'text', value: text.slice(last, start) });
    parts.push({ type: 'link', href, label: displayLabel(raw) });
    last = start + raw.length;
  }
  if (last < (text || '').length) parts.push({ type: 'text', value: text.slice(last) });
  return parts;
}
