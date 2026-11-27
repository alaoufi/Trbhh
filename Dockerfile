# syntax=docker/dockerfile:1

# ---- deps ----
FROM node:22-bookworm-slim AS deps
WORKDIR /app
# openssl is required for Prisma to detect the correct engine (debian-openssl-3.0.x)
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable
COPY package.json pnpm-lock.yaml* ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile

# ---- builder ----
FROM node:22-bookworm-slim AS builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm prisma generate
ENV NEXT_TELEMETRY_DISABLED=1
# DATABASE_URL وهمية لمرحلة البناء فقط: Prisma يتطلب المتغيّر عند إنشاء العميل أثناء
# `next build` (تجميع بيانات الصفحات)، ولا يتّصل فعلياً (الصفحات ديناميكية وقت التشغيل).
# التشغيل الإنتاجي يستخدم DATABASE_URL الحقيقية من docker-compose/.env في مرحلة runner.
ENV DATABASE_URL="mysql://build:build@127.0.0.1:3306/trbhh_build_placeholder"
# مفتاح ثابت لمعرّفات Server Actions (اختياري، سرّ بناء لا يبقى في طبقات الصورة): بدونه يولّد Next
# مفتاحاً جديداً في كل بناء فتتغير معرّفات كل النماذج، فمن فتح صفحة قبل النشر وأرسل نموذجها بعده
# (إضافة إعلان مثلاً) يُرفض طلبه ويضيع ما كتبه. بالمفتاح الثابت تبقى المعرّفات كما هي بين النشرات.
RUN --mount=type=secret,id=actions_key,required=false \
    if [ -s /run/secrets/actions_key ]; then export NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="$(cat /run/secrets/actions_key)"; fi; \
    pnpm build

# ---- runner ----
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ARG TRBHH_RELEASE_COMMIT=development
LABEL org.opencontainers.image.revision=$TRBHH_RELEASE_COMMIT
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# openssl for Prisma; fonts-kacst provides Arabic glyphs for the image watermark
# openssl for Prisma; fonts-kacst for Arabic watermark glyphs;
# default-mysql-client provides mysqldump/mysql for DB backup & restore.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates fonts-kacst fontconfig default-mysql-client tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nextjs
# كل الأوقات والتواريخ المعروضة بتوقيت الرياض (+3)
ENV TZ=Asia/Riyadh

# Standalone output already bundles the traced node_modules (including the
# Prisma client + native query engine), so we only copy public/ and static/.
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# schema kept for reference / optional CLI use
COPY --from=builder /app/prisma ./prisma
# Kept in the runtime image for the idempotent, admin-only dynamic-ads lab bootstrap.
COPY --from=builder /app/database ./database
RUN node -e "const s=process.argv[1];if(s!=='development'&&!/^[a-f0-9]{40}$/.test(s))process.exit(1);require('fs').writeFileSync('/app/RELEASE_COMMIT',s+'\\n')" "$TRBHH_RELEASE_COMMIT"

# Writable, persistent dirs owned by the runtime user. A named volume mounted at
# /app/storage inherits this ownership, so uploads (ad/classified/promo images)
# AND database backups/archives survive redeploys and restarts even though the
# app runs as the non-root `nextjs` user. Pre-create `backups` so the archival
# target exists and is writable on a fresh container without relying on runtime mkdir.
RUN mkdir -p /app/storage/uploads /app/storage/backups && chown -R nextjs:nodejs /app/storage

USER nextjs
EXPOSE 3000
ENV PORT=3000 HOSTNAME=0.0.0.0
CMD ["node", "server.js"]
