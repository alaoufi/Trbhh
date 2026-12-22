#!/usr/bin/env bash
# مراجعة الباقات والاشتراكات (قراءة فقط، لا يغيّر شيئاً ولا يطبع جوالات ولا بيانات خاصة):
#   bash packages-audit.sh
# يعرض: الباقات وأيها الافتراضية، الاشتراكات السارية والمنتهية، ما دُفع للاشتراكات،
# من ينشر بلا اشتراك وكم ينشر، وإعدادات رسوم الظهور وموافقة الإعلانات.
set -uo pipefail
# shellcheck disable=SC1091
. /etc/trbhh/db.env
my() { docker exec -i -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" trbhh-db mysql -uroot --default-character-set=utf8mb4 -N -B "$MYSQL_DATABASE" -e "$1" 2>&1; }
SUB="(SELECT user_id FROM user_packages up JOIN packages p ON p.id = up.package_id AND p.active = 1 WHERE up.expires_at IS NULL OR up.expires_at > NOW())"
echo "== الباقات: id | الاسم | السعر | إعلان/يوم | فارق ساعات | بقاء الإعلان | مدة الاشتراك | افتراضية | نشطة"
my "SELECT id, name, price, ads_per_day, gap_hours, ad_days, duration_days, is_default, active FROM packages ORDER BY sort, price, id"
echo "== الاشتراكات: الباقة | سارية | منتهية | بلا تاريخ انتهاء"
my "SELECT COALESCE(p.name, CONCAT('محذوفة#', up.package_id)), SUM(up.expires_at > NOW()), SUM(up.expires_at <= NOW()), SUM(up.expires_at IS NULL) FROM user_packages up LEFT JOIN packages p ON p.id = up.package_id GROUP BY 1"
echo "== المدفوع للاشتراكات من الرصيد: الشهر | عدد العمليات | المجموع"
my "SELECT DATE_FORMAT(created_at,'%Y-%m'), COUNT(*), -SUM(amount) FROM wallet_txns WHERE reason = 'subscription' GROUP BY 1 ORDER BY 1 DESC LIMIT 8"
echo "== الأعضاء: الكل | لهم اشتراك سارٍ"
my "SELECT (SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM $SUB s)"
echo "== إعلانات آخر 30 يوماً (غير المتاجر): من مشتركين | من غير مشتركين | ناشرون غير مشتركين"
my "SELECT SUM(user_id IN $SUB), SUM(user_id NOT IN $SUB), COUNT(DISTINCT IF(user_id NOT IN $SUB, user_id, NULL)) FROM ads WHERE created_at >= NOW() - INTERVAL 30 DAY AND COALESCE(store_only,0) = 0"
echo "== الظاهر الآن في تربح (غير المتاجر): من مشتركين | من غير مشتركين"
my "SELECT SUM(user_id IN $SUB), SUM(user_id NOT IN $SUB) FROM ads WHERE status = 1 AND state = 'active' AND COALESCE(store_only,0) = 0"
echo "== أكثر 15 ناشراً بلا اشتراك في آخر 30 يوماً: العضو | مشرف | إعلانات | أقصى عدد في يوم واحد | أيام نشر"
my "SELECT t.user_id, COALESCE(u.is_admin,0), SUM(t.n), MAX(t.n), COUNT(*) FROM (SELECT user_id, DATE(created_at) d, COUNT(*) n FROM ads WHERE created_at >= NOW() - INTERVAL 30 DAY AND COALESCE(store_only,0) = 0 AND user_id NOT IN $SUB GROUP BY user_id, d) t JOIN users u ON u.id = t.user_id GROUP BY t.user_id, u.is_admin ORDER BY 3 DESC LIMIT 15"
echo "== قرارات الحد اليومي والفاصل الزمني في آخر 30 يوماً: النوع | الإجراء | العدد"
my "SELECT kind, action, COUNT(*) FROM mod_log WHERE kind = 'limit' AND created_at >= NOW() - INTERVAL 30 DAY GROUP BY 1,2"
echo "== إعدادات ذات علاقة"
my "SELECT k, LEFT(v,40) FROM site_settings WHERE k LIKE 'platform_ad_%' OR k IN ('ads_require_approval','ad_lifetime_days','bump_on','home_max_per_seller') ORDER BY k"
echo "AUDIT_DONE"
