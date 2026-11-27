#!/usr/bin/env bash
# تشخيص شكوى «أضفت إعلاناً ولم يظهر» على الخادم المشترك (قراءة فقط، ناتج قصير، لا يطبع بيانات أعضاء):
# الإعلانات المنشأة منذ التحويل وحالتها، أخطاء التطبيق المسجلة، وحالة الحاوية وسجلها.
set -uo pipefail
# shellcheck disable=SC1091
. /etc/trbhh/db.env
SINCE="$(cut -c1-10 /srv/trbhh/went-live 2>/dev/null || date -u -d '5 days ago' +%F)"
my() { docker exec -i -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" trbhh-db mysql -uroot --default-character-set=utf8mb4 -N -B "$MYSQL_DATABASE" -e "$1" 2>&1; }
echo "== منذ $SINCE (UTC)"
echo "== الإعلانات المنشأة: اليوم | status | state | مؤرشف | موقوف من صاحبه | العدد"
my "SELECT DATE(created_at), status, state, IF(COALESCE(data_archive,'')='',0,1), paused_by_owner, COUNT(*) FROM ads WHERE created_at >= '$SINCE' GROUP BY 1,2,3,4,5 ORDER BY 1,2,3"
echo "== محاولات النشر المسجلة لكل الأعضاء (آخر 48 ساعة): المرحلة | النتيجة | العدد | آخر وقت"
my "SELECT stage, LEFT(outcome,60), COUNT(*), MAX(created_at) FROM ad_attempts WHERE created_at >= NOW() - INTERVAL 48 HOUR GROUP BY 1,2 ORDER BY 4 DESC LIMIT 15"
echo "== إعدادات تؤثر على الظهور"
my "SELECT k, LEFT(v,20) FROM site_settings WHERE k IN ('ads_approval','ads_approval_on','home_max_per_seller','schedule_on','push_on')"
echo "== أخطاء التطبيق المسجلة (error_log): العدد | الرسالة"
my "SELECT COUNT(*), LEFT(message,110) FROM error_log WHERE created_at >= '$SINCE' GROUP BY 2 ORDER BY 1 DESC LIMIT 10"
echo "== أكثر الصفحات أخطاءً: العدد | المسار"
my "SELECT COUNT(*), LEFT(SUBSTRING_INDEX(SUBSTRING_INDEX(url,'?',1),'/',5),70) FROM error_log WHERE created_at >= '$SINCE' GROUP BY 2 ORDER BY 1 DESC LIMIT 6"
echo "== الحاوية"
docker inspect -f 'restarts={{.RestartCount}} oom={{.State.OOMKilled}} started={{.State.StartedAt}}' trbhh-app 2>&1
docker stats --no-stream --format 'mem={{.MemUsage}} cpu={{.CPUPerc}}' trbhh-app 2>&1
df -h /srv/trbhh 2>/dev/null | tail -1 | awk '{print "disk /srv/trbhh used="$3" avail="$4}'
docker exec trbhh-app sh -c 'df -h /app/storage | tail -1' 2>/dev/null | awk '{print "tmpfs /app/storage used="$3" of "$2}'
echo "== سجل التطبيق منذ 96 ساعة: العدد | أول 130 حرفاً من سطر الخطأ"
docker logs --since 96h trbhh-app 2>&1 | grep -iE 'error|fail|exceed|too large|ECONN|timeout|abort|limit' | sed -E 's/[0-9]{9,}/N/g; s/05[0-9]{8}/05XXXXXXXX/g' | cut -c1-130 | sort | uniq -c | sort -rn | head -12
echo "== ما سبق كل إعادة تشغيل للتطبيق (آخر 6): الوقت | السطر"
docker logs --since 96h -t trbhh-app 2>&1 | grep -B2 -E 'Ready in|Starting\.\.\.' | grep -v -E 'Ready in|Starting\.\.\.|^--$|Local:|Network:|Next\.js' | cut -c1-170 | tail -n 12
docker inspect -f 'exit={{.State.ExitCode}} error={{.State.Error}} policy={{.HostConfig.RestartPolicy.Name}}' trbhh-app 2>&1
journalctl -k --since '5 days ago' 2>/dev/null | grep -i -E 'oom|killed process' | grep -i -E 'node|next' | tail -n 3 | cut -c1-160
echo "DIAG_DONE"
