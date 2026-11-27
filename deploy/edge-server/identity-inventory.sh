#!/usr/bin/env bash
# حصر الهويات والحسابات المرتبطة في «تربح» (قراءة فقط — لا يغيّر شيئاً ولا يطبع أرقام جوالات).
# الخطوة الأولى قبل إلغاء ميزة الهويات: نعرف كم حساباً وهوية وإعلاناً يتأثر، وأين التداخل.
#   bash identity-inventory.sh
set -uo pipefail
# shellcheck disable=SC1091
. /etc/trbhh/db.env
my() { docker exec -i -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" trbhh-db mysql -uroot --default-character-set=utf8mb4 -N -B "$MYSQL_DATABASE" -e "$1" 2>&1; }
echo "== 1) الأعضاء والهويات: الإجمالي"
my "SELECT 'users', COUNT(*) FROM users UNION ALL SELECT 'profiles', COUNT(*) FROM profiles UNION ALL SELECT 'users_with_profiles', COUNT(DISTINCT user_id) FROM profiles"
echo "== 2) الهويات حسب النوع: النوع | أساسية | الحالة | العدد"
my "SELECT type, is_default, status, COUNT(*) FROM profiles GROUP BY 1,2,3 ORDER BY 1,2 DESC"
echo "== 3) الأعضاء حسب عدد الهويات الشخصية: عدد الهويات | عدد الأعضاء"
my "SELECT n, COUNT(*) FROM (SELECT user_id, COUNT(*) n FROM profiles WHERE type='personal' GROUP BY user_id) t GROUP BY n ORDER BY n"
echo "== 4) شذوذ: أعضاء لهم أكثر من هوية «أساسية» (عدد الأساسيات | عدد الأعضاء)"
my "SELECT n, COUNT(*) FROM (SELECT user_id, COUNT(*) n FROM profiles WHERE type='personal' AND is_default=1 GROUP BY user_id HAVING n > 1) t GROUP BY n ORDER BY n"
echo "== 5) شذوذ: هويات بلا عضو موجود | أعضاء لهم هويات شخصية بلا أي أساسية"
my "SELECT (SELECT COUNT(*) FROM profiles p LEFT JOIN users u ON u.id=p.user_id WHERE u.id IS NULL), (SELECT COUNT(*) FROM (SELECT user_id FROM profiles WHERE type='personal' GROUP BY user_id HAVING SUM(is_default)=0) t)"
echo "== 6) أصحاب الهويات المتعددة (أكثر 25): رقم العضو | اسم الحساب | هويات شخصية | منها أساسية | متاجر | إعلاناته"
my "SELECT p.user_id, LEFT(COALESCE(u.name,''),22), SUM(p.type='personal'), SUM(p.type='personal' AND p.is_default=1), SUM(p.type='store'), (SELECT COUNT(*) FROM ads a WHERE a.user_id=p.user_id) FROM profiles p LEFT JOIN users u ON u.id=p.user_id GROUP BY p.user_id, u.name HAVING SUM(p.type='personal') > 1 ORDER BY 3 DESC, 6 DESC LIMIT 25"
echo "== 7) الإعلانات حسب هوية النشر: الهوية | العدد | منها منشور"
my "SELECT CASE WHEN a.profile_id IS NULL THEN 'بلا هوية (الحساب نفسه)' WHEN p.id IS NULL THEN 'هوية محذوفة' WHEN p.type='store' THEN 'هوية متجر' WHEN p.is_default=1 THEN 'شخصية أساسية' ELSE 'شخصية إضافية' END, COUNT(*), SUM(a.status=1 AND a.state='1') FROM ads a LEFT JOIN profiles p ON p.id=a.profile_id GROUP BY 1 ORDER BY 2 DESC"
echo "== 8) تداخل: إعلانات منشورة بهوية عضو آخر (يجب أن يكون 0)"
my "SELECT COUNT(*) FROM ads a JOIN profiles p ON p.id=a.profile_id WHERE p.user_id <> a.user_id"
echo "== 9) جداول أخرى مرتبطة بالهوية: الجدول | صفوف لها هوية"
my "SELECT 'comments', COUNT(*) FROM comments WHERE profile_id IS NOT NULL UNION ALL SELECT 'favorites', COUNT(*) FROM favorites WHERE profile_id IS NOT NULL UNION ALL SELECT 'review_ads', COUNT(*) FROM review_ads WHERE profile_id IS NOT NULL"
echo "== 10) الحسابات المرتبطة (دخول واحد لعدة حسابات): مجموعات | حسابات مرتبطة"
my "SELECT COUNT(DISTINCT group_id), COUNT(*) FROM account_links"
echo "== 11) المجموعات حسب الحجم: عدد الحسابات في المجموعة | عدد المجموعات"
my "SELECT n, COUNT(*) FROM (SELECT group_id, COUNT(*) n FROM account_links GROUP BY group_id) t GROUP BY n ORDER BY n"
echo "== 12) أكبر المجموعات (15): رقم المجموعة | عدد الحسابات | أرقام الأعضاء"
my "SELECT group_id, COUNT(*), LEFT(GROUP_CONCAT(user_id ORDER BY user_id),80) FROM account_links GROUP BY group_id ORDER BY 2 DESC LIMIT 15"
echo "== 13) اشتراكات باقة الهويات السارية: عدد الأعضاء | أبعد تاريخ انتهاء"
my "SELECT COUNT(*), COALESCE(MAX(identity_paid_until),'') FROM users WHERE identity_paid_until > NOW()"
echo "== 14) مدفوعات باقة الهويات في المحفظة (للاسترداد إن لزم): عدد الحركات | المجموع"
my "SELECT COUNT(*), COALESCE(SUM(ABS(amount)),0) FROM wallet_txns WHERE note LIKE '%باقة الهويات%'"
echo "INVENTORY_DONE $(date -u +%FT%TZ)"
