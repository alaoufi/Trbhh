/** @type {import('next').NextConfig} */
const mediaHost = (process.env.NEXT_PUBLIC_MEDIA_BASE || 'https://trbhh.sa')
  .replace(/^https?:\/\//, '')
  .replace(/\/$/, '');

// مصادر السكربتات الخارجية المسموحة فقط (بدل السماح لأي https): ختم «المركز السعودي للأعمال»
// وبيكسلات الإعلانات الأربعة في src/components/ad-pixels.tsx (تعمل فقط إن ضُبطت معرّفاتها).
// أي سكربت خارجي جديد يجب أن يُضاف هنا وإلا حجبه المتصفح.
const SCRIPT_HOSTS = [
  'https://eauthenticate.saudibusiness.gov.sa',
  'https://connect.facebook.net', 'https://www.googletagmanager.com',
  'https://analytics.tiktok.com', 'https://sc-static.net',
].join(' ');

const nextConfig = {
  async headers() {
    return [
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
        ],
      },
      // صور public/ الثابتة: أسماؤها غير مرقّمة بإصدار، فيوم واحد في المتصفح وأسبوع مع إعادة تحقق في الخلفية.
      {
        source: '/:file(logo-header.*|payment-card-symbolic\\.webp|icon-.*\\.png|apple-icon\\.png|placeholder-ad\\.svg)',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
        ],
      },
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: `default-src 'self'; base-uri 'self'; frame-ancestors 'self'; frame-src 'self' https://eauthenticate.saudibusiness.gov.sa; form-action 'self'; object-src 'none'; img-src 'self' data: blob: https: http:; media-src 'self' blob: https: http:; script-src 'self' 'unsafe-inline' ${SCRIPT_HOSTS}; style-src 'self' 'unsafe-inline'; font-src 'self' data: https:; connect-src 'self' https: wss:` },
          { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), microphone=()' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        ],
      },
      // Exact OAuth pages override the global policy after it has matched.
      // The owner's confirmation POST follows Salla's authorization + login hosts.
      {
        source: '/api/integrations/salla/authorize',
        headers: [
          { key: 'Content-Security-Policy', value: "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.salla.sa https://s.salla.sa; frame-ancestors 'none'; base-uri 'none'" },
          { key: 'Referrer-Policy', value: 'strict-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
      {
        source: '/api/integrations/salla/callback',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ];
  },
  // Public aliases — Google Play's Data-safety checker fetches /privacy directly.
  // TWA digital asset links must live at /.well-known/ — served by an API route.
  async rewrites() {
    return [{ source: '/.well-known/assetlinks.json', destination: '/api/assetlinks' }];
  },
  async redirects() {
    const pageAliases = ['about', 'faq', 'privacy', 'terms', 'contact'].map((slug) => ({
      source: `/${slug}`,
      destination: `/pages/${slug}`,
      permanent: true,
    }));
    // روابط الموقع القديمة: /show_ads/{اسم}/{رقم} → /ads/{رقم} (تحويل دائم 301)
    // لحفظ أرشفة قوقل والروابط المشاركة القديمة من صفحة 404.
    const legacyAdLinks = [
      { source: '/show_ads/:slug/:id(\\d+)', destination: '/ads/:id', permanent: true },
      { source: '/show_ads/:id(\\d+)', destination: '/ads/:id', permanent: true },
    ];
    // /home كانت الصفحة الرئيسية على الموقع القديم (لارافيل) — تحويلها للرئيسية الجديدة.
    const legacyHome = [{ source: '/home', destination: '/', permanent: true }];
    return [...pageAliases, ...legacyAdLinks, ...legacyHome];
  },
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  // keep sharp external so the standalone output traces its native binaries
  serverExternalPackages: ['sharp'],
  // Deployment is blocked by TypeScript errors; ESLint runs as a separate CI step.
  typescript: { ignoreBuildErrors: false },
  images: {
    formats: ['image/avif', 'image/webp'],
    // Allow any host: legacy ad photos may reference old external media hosts.
    // An unlisted host made next/image throw a CLIENT-side exception that blanked
    // the whole page (ad detail, home, store cards) even though the ad was saved.
    remotePatterns: [
      { protocol: 'https', hostname: mediaHost },
      { protocol: 'https', hostname: 'trbhh.sa' },
      { protocol: 'https', hostname: 'trbhh.com' },
      { protocol: 'https', hostname: '**' },
      { protocol: 'http', hostname: '**' },
    ],
  },
  experimental: {
    optimizePackageImports: ['lucide-react'],
    // Server Actions cap the request body at 1MB by default — too small for photo/
    // video/audio uploads (ads, classified, promo banners). Raise it accordingly.
    // الحد 60: فيديو الإعلان وحده حتى 25 ميجا، ومعه الصور والصوت في نفس الطلب، فحدّ 30 كان يرفض
    // الإعلان كاملاً عند اجتماعها.
    serverActions: { bodySizeLimit: '60mb' },
    // وجود الـmiddleware يجعل Next يحتفظ بأول 10 ميجا فقط من أي طلب ويقطع الباقي افتراضياً، فيفشل
    // تحليل النموذج («Unexpected end of form») ولا يُحفظ الإعلان إن تجاوزت صوره وفيديوه 10 ميجا.
    proxyClientMaxBodySize: '60mb',
  },
};
export default nextConfig;
