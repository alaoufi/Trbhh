import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

/** فحص صحة للمراقبة الخارجية: الموقع يعمل وقاعدة البيانات تجيب. لا يكشف أي تفاصيل. */
export async function GET() {
  const headers = { 'Cache-Control': 'no-store, max-age=0', 'X-Content-Type-Options': 'nosniff' };
  try {
    await prisma.$queryRaw`SELECT 1`;
    return Response.json({ ok: true }, { headers });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers });
  }
}
