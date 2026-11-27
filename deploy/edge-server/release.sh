#!/usr/bin/env bash
# نشر الحفظة الحالية في /opt/trbhh على الخادم المشترك: يبني الصورة الجديدة والقديمة ما زالت تخدم،
# ثم يبدّل الحاوية (ثوانٍ)، ويتحقق أن التطبيق يعرض الحفظة نفسها ويجيب، وإلا يرجع للسابقة تلقائياً.
# يمس حاويات وصور trbhh-* فقط.
set -euo pipefail
cd /opt/trbhh
COMPOSE=(docker compose -f deploy/edge-server/compose.yml)
# نشر واحد في المرة: نشران متداخلان يتنازعان اسم الحاوية (ظهر ذلك مرتين). الثاني ينتظر الأول حتى 30 دقيقة.
exec 9>/srv/trbhh/tmp/release.lock
flock -w 1800 9 || { echo "RELEASE_FAILED نشر آخر ما زال يعمل"; exit 1; }
STATE=/srv/trbhh/release-current
commit="$(git rev-parse HEAD)"
prev="$(cat "$STATE" 2>/dev/null || true)"

probe() { local path="$1"; shift; curl -fsS --max-time 5 -H 'Host: trbhh.sa' -H 'X-Forwarded-Proto: https' "$@" "http://127.0.0.1:8101$path"; }
wait_live() {
  local want="$1" i
  for i in $(seq 1 90); do
    if probe /api/version 2>/dev/null | grep -q "\"$want\"" && probe / -o /dev/null 2>/dev/null \
       && [[ "$(docker inspect -f '{{.State.Status}}' trbhh-redis 2>/dev/null)" == running ]]; then return 0; fi
    sleep 2
  done
  return 1
}

# مفتاح معرّفات النماذج: يُنشأ مرة واحدة ويبقى، فلا تتغير المعرّفات بين النشرات (لا يُطبع).
if [[ ! -s /etc/trbhh/actions.key ]]; then
  ( umask 077; openssl rand -base64 32 | tr -d '\n' > /etc/trbhh/actions.key )
  echo "release: created /etc/trbhh/actions.key"
fi
echo "release: building $commit (live: ${prev:-none})"
# سجل البناء الطويل يُحفظ في ملف ولا يُطبع إلا آخره عند الفشل.
BUILD_LOG=/srv/trbhh/tmp/build.log
# سرّ البناء ملف خارج مجلد المستودع (/etc/trbhh/actions.key): بناء compose عبر bake يرفض قراءته بلا إذن،
# فنبني بالمسار العادي، ونسمح بالقراءة إن استُخدم bake على أي حال.
if ! COMPOSE_BAKE=false BUILDX_BAKE_ENTITLEMENTS_FS=0 TRBHH_RELEASE_COMMIT="$commit" "${COMPOSE[@]}" build app > "$BUILD_LOG" 2>&1; then
  tail -n 40 "$BUILD_LOG"; echo "RELEASE_FAILED build (السجل الكامل: $BUILD_LOG)"; exit 1
fi
echo "release: built"
TRBHH_RELEASE_COMMIT="$commit" "${COMPOSE[@]}" up -d --no-build 2>&1 | grep -v -E 'Running|Pulling|Pulled|Download|Extract|Waiting|Verifying|layer' || true
if wait_live "$commit"; then
  echo "$commit" > "$STATE"
  # صور تربح الأقدم من الحالية والسابقة تُزال (صور هذا الموقع فقط).
  docker images trbhh-app --format '{{.Tag}}' | grep -E '^[0-9a-f]{40}$' | grep -v -e "^$commit\$" -e "^${prev:-none}\$" | xargs -r -I{} docker rmi "trbhh-app:{}" >/dev/null 2>&1 || true
  echo "RELEASE_OK $commit"
  exit 0
fi
echo "release: $commit did not become healthy"
docker logs --tail 40 trbhh-app 2>&1 | sed 's/^/app| /' || true
if [[ "$prev" =~ ^[0-9a-f]{40}$ ]] && docker image inspect "trbhh-app:$prev" >/dev/null 2>&1; then
  TRBHH_RELEASE_COMMIT="$prev" "${COMPOSE[@]}" up -d --no-build app
  wait_live "$prev" && echo "RELEASE_FAILED rolled back to $prev" || echo "RELEASE_FAILED and rollback to $prev is not healthy"
else
  echo "RELEASE_FAILED no previous release to roll back to"
fi
exit 1
