#!/usr/bin/env bash
# لماذا لا ينشر عضو بعينه؟ (قراءة فقط، لا يطبع أرقام جوالات ولا بيانات خاصة)
#   bash member-posting.sh "ابو ماجد1"
# يبحث بالاسم في الأعضاء والهويات، ويعرض لكل حساب: الحظر، إعلاناته الأخيرة وحالتها، محاولات النشر
# المحتسبة يومياً، قرارات الرقابة الأخيرة، وأخطاء التطبيق المسجلة باسمه.
set -uo pipefail
# shellcheck disable=SC1091
. /etc/trbhh/db.env
name="${1:-}"
[[ -n "$name" ]] || { echo "الاستعمال: $0 \"اسم العضو\"" >&2; exit 2; }
[[ "$name" != *"'"* && "$name" != *"\\"* && ${#name} -le 60 ]] || { echo "اسم غير صالح" >&2; exit 2; }
my() { docker exec -i -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" trbhh-db mysql -uroot --default-character-set=utf8mb4 -N -B "$MYSQL_DATABASE" -e "$1" 2>&1; }
ids="$(my "SELECT id FROM users WHERE name LIKE '%$name%' UNION SELECT user_id FROM profiles WHERE name LIKE '%$name%' UNION SELECT user_id FROM stores WHERE store_name LIKE '%$name%' LIMIT 5" | tr '\n' ',' | sed 's/,$//')"
[[ "$ids" =~ ^[0-9,]+$ ]] || { echo "NOT_FOUND: لا عضو ولا هوية بهذا الاسم"; exit 1; }
echo "== الحسابات: id | الاسم | حظر | حظر حتى | سبب الحظر"
my "SELECT id, LEFT(COALESCE(name,''),30), ban, COALESCE(ban_until,''), LEFT(COALESCE(ban_reason,''),40) FROM users WHERE id IN ($ids)"
echo "== اشتراك الهويات الإضافية: id | مدفوع حتى | عدد الهويات المدفوعة | الخطة"
my "SELECT id, COALESCE(identity_paid_until,'لا اشتراك'), COALESCE(identity_accounts,0), COALESCE(identity_plan,'') FROM users WHERE id IN ($ids)"
echo "== إعدادات باقة الهويات"
my "SELECT k, LEFT(v,40) FROM site_settings WHERE k LIKE 'identity%' LIMIT 8"
echo "== هوياته: id | النوع | أساسية | أُنشئت | الاسم"
my "SELECT id, type, is_default, COALESCE(created_at,''), LEFT(COALESCE(name,''),30) FROM profiles WHERE user_id IN ($ids) LIMIT 8"
echo "== متاجره: id | الاسم | الحالة | الاشتراك حتى | عدد منتجاته"
my "SELECT s.id, LEFT(COALESCE(s.store_name,''),30), s.status, COALESCE(s.sub_until,''), (SELECT COUNT(*) FROM store_products p WHERE p.store_id = s.id) FROM stores s WHERE s.user_id IN ($ids)"
echo "== آخر 6 منتجات أُضيفت لمتاجره: رقم الإعلان | وقت الإضافة | حالة الإعلان"
my "SELECT p.ad_id, p.created_at, COALESCE((SELECT CONCAT(a.status,'/',a.state) FROM ads a WHERE a.id = p.ad_id),'محذوف') FROM store_products p JOIN stores s ON s.id = p.store_id WHERE s.user_id IN ($ids) ORDER BY p.created_at DESC LIMIT 6"
echo "== آخر 8 إعلانات: id | وقت الإنشاء UTC | status | state | مؤرشف | موقوف | مجدول | العنوان"
my "SELECT id, created_at, status, state, IF(COALESCE(data_archive,'')='',0,1), paused_by_owner, COALESCE(publish_at,''), LEFT(title,40) FROM ads WHERE user_id IN ($ids) ORDER BY id DESC LIMIT 8"
echo "== إعلاناته في آخر 7 أيام: اليوم | العدد"
my "SELECT DATE(created_at), COUNT(*) FROM ads WHERE user_id IN ($ids) AND created_at >= NOW() - INTERVAL 7 DAY GROUP BY 1 ORDER BY 1"
echo "== النشر المحتسب على باقته (ad_publish_log) آخر 7 أيام: اليوم | العدد | آخر وقت"
my "SELECT DATE(created_at), COUNT(*), MAX(created_at) FROM ad_publish_log WHERE user_id IN ($ids) AND created_at >= NOW() - INTERVAL 7 DAY GROUP BY 1 ORDER BY 1"
echo "== محاولات النشر المسجلة (آخر 12): الوقت | المرحلة | النتيجة | الوجهة | الحجم ميجا"
my "SELECT created_at, stage, LEFT(outcome,90), dest, ROUND(bytes/1048576,1) FROM ad_attempts WHERE user_id IN ($ids) ORDER BY id DESC LIMIT 12"
echo "== قرارات الرقابة آخر 7 أيام: الوقت | النوع | الفئة | الإجراء | المصطلح"
my "SELECT created_at, kind, COALESCE(category,''), action, LEFT(COALESCE(term,''),40) FROM mod_log WHERE user_id IN ($ids) AND created_at >= NOW() - INTERVAL 7 DAY ORDER BY id DESC LIMIT 8"
echo "== أخطاء التطبيق باسمه آخر 7 أيام: الوقت | الرسالة | الصفحة"
my "SELECT created_at, LEFT(message,90), LEFT(SUBSTRING_INDEX(COALESCE(url,''),'?',1),50) FROM error_log WHERE user_id IN ($ids) AND created_at >= NOW() - INTERVAL 7 DAY ORDER BY id DESC LIMIT 8"
echo "== وقت الخادم الآن UTC: $(date -u +'%F %T')"
echo "== سجل التطبيق آخر 6 ساعات (نشر الإعلان): العدد | السطر"
docker logs --since 6h trbhh-app 2>&1 | grep -iE 'ads/new|createAd|Unexpected end|exceeded|Server Action|storeOneImage|فشل حفظ' | sed -E 's/[0-9]{9,}/N/g' | cut -c1-140 | sort | uniq -c | sort -rn | head -8
echo "MEMBER_DONE"
