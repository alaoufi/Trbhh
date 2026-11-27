#!/usr/bin/env bash
# حصر تفصيلي (قراءة فقط) للأعضاء الذين لهم أكثر من هوية شخصية، وللحسابات المرتبطة — لخطة الفصل.
# لا يطبع أرقام الجوالات: آخر 3 أرقام فقط للمقارنة.
set -uo pipefail
# shellcheck disable=SC1091
. /etc/trbhh/db.env
my() { docker exec -i -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" trbhh-db mysql -uroot --default-character-set=utf8mb4 -N -B "$MYSQL_DATABASE" -e "$1" 2>&1; }
MULTI="(SELECT user_id FROM profiles WHERE type='personal' GROUP BY user_id HAVING COUNT(*) > 1)"
echo "== أ) هويات أصحاب الهويتين: عضو | هوية | الاسم | أُنشئت | جوال الهوية ..xxx | يطابق جوال الحساب؟ | إعلانات بها | منشور | تعليقات | تقييمات"
my "SELECT p.user_id, p.id, LEFT(COALESCE(p.name,''),24), DATE(p.created_at), COALESCE(RIGHT(p.phone,3),'-'), IF(p.phone IS NULL,'-',IF(CONVERT(RIGHT(REPLACE(p.phone,' ',''),9) USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(RIGHT(REPLACE(COALESCE(u.phoneNumber,''),' ',''),9) USING utf8mb4) COLLATE utf8mb4_unicode_ci,'نعم','لا')), (SELECT COUNT(*) FROM ads a WHERE a.profile_id=p.id), (SELECT COUNT(*) FROM ads a WHERE a.profile_id=p.id AND a.status=1 AND a.state='1'), (SELECT COUNT(*) FROM comments c WHERE c.profile_id=p.id), (SELECT COUNT(*) FROM review_ads r WHERE r.profile_id=p.id) FROM profiles p JOIN users u ON u.id=p.user_id WHERE p.type='personal' AND p.user_id IN $MULTI ORDER BY p.user_id, p.id"
echo "== ب) هل لجوال الهوية حساب عضو آخر ما زال موجوداً؟ هوية | عضو الهوية | عضو آخر بنفس الجوال"
my "SELECT p.id, p.user_id, u2.id FROM profiles p JOIN users u2 ON u2.id <> p.user_id AND p.phone IS NOT NULL AND LENGTH(p.phone) >= 9 AND CONVERT(RIGHT(REPLACE(u2.phoneNumber,' ',''),9) USING utf8mb4) COLLATE utf8mb4_unicode_ci = CONVERT(RIGHT(REPLACE(p.phone,' ',''),9) USING utf8mb4) COLLATE utf8mb4_unicode_ci WHERE p.type='personal' AND p.user_id IN $MULTI ORDER BY p.user_id"
echo "== ج) تواريخ إنشاء الهويات الشخصية: اليوم | العدد (دفعة واحدة = ترحيل آلي)"
my "SELECT DATE(created_at), COUNT(*) FROM profiles WHERE type='personal' GROUP BY 1 ORDER BY 2 DESC LIMIT 6"
echo "== د) الحسابات المرتبطة: مجموعة | عضو | الاسم | إعلاناته | له متجر | طريقة الربط | تاريخ الربط"
my "SELECT l.group_id, l.user_id, LEFT(COALESCE(u.name,''),24), (SELECT COUNT(*) FROM ads a WHERE a.user_id=l.user_id), (SELECT COUNT(*) FROM stores s WHERE s.user_id=l.user_id), l.mode, DATE(l.created_at) FROM account_links l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.group_id, l.user_id"
echo "== هـ) إعلانات بلا هوية: عدد أصحابها | منهم من له هوية الآن"
my "SELECT COUNT(DISTINCT a.user_id), COUNT(DISTINCT p.user_id) FROM ads a LEFT JOIN profiles p ON p.user_id=a.user_id WHERE a.profile_id IS NULL"
echo "== و) هويات المتاجر: عددها | متاجر بلا هوية | إعلانات المتاجر (store_products) بلا هوية متجر"
my "SELECT (SELECT COUNT(*) FROM profiles WHERE type='store'), (SELECT COUNT(*) FROM stores s WHERE NOT EXISTS (SELECT 1 FROM profiles p WHERE p.store_id=s.id)), (SELECT COUNT(*) FROM store_products sp JOIN ads a ON a.id=sp.ad_id LEFT JOIN profiles p ON p.id=a.profile_id WHERE p.id IS NULL OR p.type<>'store')"
echo "DETAIL_DONE $(date -u +%FT%TZ)"
