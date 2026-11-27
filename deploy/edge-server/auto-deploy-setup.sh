#!/usr/bin/env bash
# يفعّل النشر التلقائي لـ«تربح» (مرة واحدة): مهمة cron كل دقيقتين تشغّل auto-deploy.sh.
# للإيقاف: rm /etc/cron.d/trbhh-autodeploy
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "شغّله بصلاحية root" >&2; exit 2; }
install -d -m 700 /srv/trbhh/tmp
cat > /etc/cron.d/trbhh-autodeploy <<'CRON'
# نشر تلقائي لتربح بعد نجاح فحوص GitHub — deploy/edge-server/auto-deploy.sh
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
*/2 * * * * root bash /opt/trbhh/deploy/edge-server/auto-deploy.sh >> /srv/trbhh/tmp/autodeploy.log 2>&1
CRON
chmod 644 /etc/cron.d/trbhh-autodeploy
echo "AUTODEPLOY_ON — كل دقيقتين. الحالة: cat /srv/trbhh/autodeploy.status"
