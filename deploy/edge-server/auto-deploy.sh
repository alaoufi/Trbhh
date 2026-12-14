#!/usr/bin/env bash
# نشر تلقائي لـ«تربح» على الخادم المشترك: كل دقيقتين (cron) يقارن آخر حفظة على فرع التطوير بالمنشور،
# وإن اختلفا ونجحت فحوص GitHub لتلك الحفظة (الجودة + Semgrep + ZAP) ينشرها بـrelease.sh.
# - حفظة فشلت فحوصها أو فشل بناؤها لا تُنشر ولا تُعاد محاولتها حتى تأتي حفظة جديدة.
# - لا أسرار: المستودع عام وحالة الفحوص تُقرأ بلا مفتاح. يمس موارد trbhh فقط.
set -uo pipefail
BRANCH=claude/hostinger-vps-project-amw8vb
REPO=alaoufi/Trbhh
STATUS=/srv/trbhh/autodeploy.status
FAILED=/srv/trbhh/autodeploy.failed
say() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee "$STATUS"; }
exec 8>/srv/trbhh/tmp/autodeploy.lock
flock -n 8 || exit 0
cd /opt/trbhh || exit 1
git fetch -q origin "$BRANCH" 2>/dev/null || { say "fetch-failed"; exit 0; }
target="$(git rev-parse "origin/$BRANCH")"
live="$(cat /srv/trbhh/release-current 2>/dev/null || true)"
[[ "$target" != "$live" ]] || exit 0
[[ "$(cat "$FAILED" 2>/dev/null || true)" != "$target" ]] || exit 0
# فحوص GitHub لحفظة: لا تُنشر إلا إن اكتملت الثلاثة بنجاح. none = لم يُشغَّل لها أي فحص.
checks() {
  curl -fsS --max-time 20 -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$REPO/commits/$1/check-runs?per_page=100" 2>/dev/null | python3 -c '
import json, sys
try: runs = json.load(sys.stdin).get("check_runs", [])
except Exception: print("unknown"); sys.exit()
need = {"quality": None, "Semgrep": None, "ZAP": None}
for r in runs:
    for k in need:
        if k in r.get("name", ""): need[k] = (r.get("status"), r.get("conclusion"))
if all(v is None for v in need.values()): print("none")
elif any(v is None or v[0] != "completed" for v in need.values()): print("pending")
elif all(v[1] == "success" for v in need.values()): print("ok")
else: print("failed:" + ",".join(k for k, v in need.items() if v[1] != "success"))
' 2>/dev/null || echo unknown
}
verdict="$(checks "$target")"
# تغييرات المستندات وحدها لا تشغّل فحوص GitHub: يُعتمد حكم أحدث حفظة غيّرت الكود إن لم يختلف عنها الهدف إلا بالمستندات.
if [[ "$verdict" == none ]]; then
  code="$(git log -1 --format=%H "$target" -- . ':(exclude)*.md' ':(exclude)docs' 2>/dev/null || true)"
  if [[ -n "$code" && "$code" != "$target" ]] && git diff --quiet "$code" "$target" -- . ':(exclude)*.md' ':(exclude)docs'; then
    verdict="$(checks "$code")"
  fi
fi
case "$verdict" in
  ok) ;;
  failed:*) echo "$target" > "$FAILED"; say "blocked $target checks $verdict"; exit 0 ;;
  *) say "waiting $target checks=$verdict"; exit 0 ;;
esac
git merge -q --ff-only "origin/$BRANCH" 2>/dev/null || { say "not-fast-forward $target"; exit 0; }
say "deploying $target"
if bash deploy/edge-server/release.sh > /srv/trbhh/tmp/release.out 2>&1; then
  say "deployed $target"
else
  echo "$target" > "$FAILED"
  say "release-failed $target ($(tail -n 1 /srv/trbhh/tmp/release.out | cut -c1-120))"
fi
