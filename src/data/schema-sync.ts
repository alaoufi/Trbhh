import 'server-only';
import { prisma } from '@/lib/prisma';
import { COMMERCE_DDL } from '@/lib/commerce/schema';
import { FINANCE_DDL, FINANCE_UPGRADE_DDL } from '@/lib/finance/schema';
import {ensureFinanceTaxRevisionIndexes} from '@/lib/finance/tax-index-upgrade';
import { ACCESS_CONTROL_DDL } from '@/lib/access-control/schema';
import { CATEGORY_DDL } from '@/lib/ad-categories/schema';
import { SUPPLIER_DDL } from '@/lib/suppliers/schema';
import { ONBOARDING_DDL } from '@/lib/suppliers/onboarding-schema';
import { CJ_DDL } from '@/lib/cj/schema';

/**
 * Single source of truth for every column/table the app self-provisions on the
 * legacy database. Consolidates the DDL that used to be scattered across
 * per-module `ensure()` functions (merchant, moderation, roles, …).
 *
 * - Every statement is idempotent (CREATE IF NOT EXISTS; ALTER swallowed when
 *   the column already exists), so re-running is always safe.
 * - Promise-cached: concurrent first requests share one run (the old
 *   per-module `let ensured = false` flags raced on cold start).
 * - Invoked once at server boot via src/instrumentation.ts, and lazily by the
 *   data modules as a belt-and-suspenders guard.
 *
 * NOTE (Phase 2 of docs/REBUILD-PLAN.md): this module is the stepping stone to
 * real `prisma migrate` baselining — the DDL below must stay in lockstep with
 * prisma/schema.prisma, which now declares all of these columns/tables.
 */

const STATEMENTS: string[] = [
  ...COMMERCE_DDL,
  // Additive upgrades for order-item tables that predate price/variant snapshots.
  // Existing orders remain intact: old rows get a null list price/snapshot and
  // zero discount/empty variant key, while new checkouts persist full snapshots.
  `ALTER TABLE commerce_order_items ADD COLUMN list_unit_price_minor INT NULL`,
  `ALTER TABLE commerce_order_items ADD COLUMN discount_minor INT NOT NULL DEFAULT 0`,
  `ALTER TABLE commerce_order_items ADD COLUMN variant_key VARCHAR(191) COLLATE utf8mb4_bin NOT NULL DEFAULT ''`,
  `ALTER TABLE commerce_order_items ADD COLUMN variant_snapshot JSON NULL`,
  // ترقية القواعد القائمة لأعمدة أنواع البائع/تفصيل السعر/العرض والشحن (تُبتلَع إن وُجدت).
  // على القواعد الجديدة تُنشأ ضمن CREATE في COMMERCE_DDL؛ هذه للقواعد التي تسبق إضافتها.
  `ALTER TABLE commerce_products ADD COLUMN seller_type VARCHAR(24) NOT NULL DEFAULT 'trbhh'`,
  `ALTER TABLE commerce_products ADD COLUMN seller_member_id BIGINT UNSIGNED NULL`,
  `ALTER TABLE commerce_products ADD COLUMN shipping_minor INT NOT NULL DEFAULT 0`,
  `ALTER TABLE commerce_products ADD COLUMN item_price_minor INT NOT NULL DEFAULT 0`,
  `ALTER TABLE commerce_products ADD COLUMN site_commission_minor INT NOT NULL DEFAULT 0`,
  `ALTER TABLE commerce_products ADD COLUMN member_commission_minor INT NOT NULL DEFAULT 0`,
  `ALTER TABLE commerce_products ADD COLUMN sale_listed TINYINT NOT NULL DEFAULT 1`,
  `ALTER TABLE commerce_orders ADD COLUMN carrier VARCHAR(120) NOT NULL DEFAULT ''`,
  `ALTER TABLE commerce_orders ADD COLUMN tracking_number VARCHAR(160) NOT NULL DEFAULT ''`,
  `ALTER TABLE commerce_orders ADD COLUMN shipped_at DATETIME(3) NULL`,
  `ALTER TABLE cj_orders ADD COLUMN cj_lines_json TEXT NULL`,
  ...FINANCE_DDL,
  ...FINANCE_UPGRADE_DDL,
  ...ACCESS_CONTROL_DDL,
  ...CATEGORY_DDL,
  ...SUPPLIER_DDL,
  ...ONBOARDING_DDL,
  ...CJ_DDL,
  `ALTER TABLE commerce_suppliers ADD COLUMN store_coordinator_phone VARCHAR(20) NOT NULL DEFAULT ''`,
  `ALTER TABLE supplier_connections ADD COLUMN oauth_scope_version INT NOT NULL DEFAULT 0`,
  `ALTER TABLE supplier_integration_profiles ADD COLUMN oauth_invite_expires_at DATETIME(3) NULL`,
  `ALTER TABLE supplier_integration_profiles ADD COLUMN oauth_last_attempt_at DATETIME(3) NULL`,
  `ALTER TABLE supplier_integration_profiles ADD COLUMN oauth_last_error VARCHAR(80) NOT NULL DEFAULT ''`,
  `ALTER TABLE supplier_coordinator_notifications ADD COLUMN provider_message_id VARCHAR(191) NOT NULL DEFAULT ''`,
  `ALTER TABLE supplier_orders ADD COLUMN external_order_url VARCHAR(2048) NOT NULL DEFAULT ''`,
  `ALTER TABLE supplier_orders ADD COLUMN external_customer_id VARCHAR(191) NULL`,
  `ALTER TABLE users ADD COLUMN auth_session_version VARCHAR(64) NOT NULL DEFAULT '0'`,
  /* تفعيل الإدارة للبيع المباشر لهذا العضو الموثوق (من صفحة تفاصيل العضو). لا يبيع
     العضو مباشرةً إلا بهذا التفعيل + كونه موثوقاً + تفعيل المفتاح العام. */
  `ALTER TABLE users ADD COLUMN direct_sale_approved TINYINT NOT NULL DEFAULT 0`,
  /* تأمين رصيد العضو الموثوق (بالهللة): ضمان يُعوَّض منه العميل عند إخلال العضو بشروط
     السلعة. يُضاف من الإدارة أو يشحنه العضو من رصيده. لا تُعرض سلع مجموع (السعر×المخزون)
     يتجاوز هذا التأمين. */
  `ALTER TABLE users ADD COLUMN sale_deposit_minor BIGINT NOT NULL DEFAULT 0`,
  /* Authentication: encrypted confirmed TOTP credentials and durable attempt limits. */
  `CREATE TABLE IF NOT EXISTS auth_mfa (
    user_id BIGINT UNSIGNED PRIMARY KEY,
    secret TEXT NOT NULL,
    recovery_hashes TEXT NOT NULL,
    last_step BIGINT NOT NULL DEFAULT -1,
    version VARCHAR(64) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS auth_security_limits (
    k VARCHAR(128) PRIMARY KEY,
    hits INT NOT NULL DEFAULT 0,
    expires_at DATETIME NOT NULL,
    INDEX auth_security_limits_expires_at_idx (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  /* ---- administration message inbox: archive state per member thread ---- */
  `CREATE TABLE IF NOT EXISTS admin_message_threads (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    admin_id INT NOT NULL,
    member_id INT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'open',
    archived_at TIMESTAMP NULL,
    archived_by INT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_admin_message_thread (admin_id, member_id),
    KEY admin_message_thread_status (admin_id, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* ---- stores: merchant branding & business metadata ---- */
  `ALTER TABLE stores ADD COLUMN store_name VARCHAR(120) NULL`,
  `ALTER TABLE stores ADD COLUMN brand_color VARCHAR(9) NULL`,
  `ALTER TABLE stores ADD COLUMN about TEXT NULL`,
  `ALTER TABLE stores ADD COLUMN banner VARCHAR(16) NULL`,
  `ALTER TABLE stores ADD COLUMN tagline VARCHAR(160) NULL`,
  `ALTER TABLE stores ADD COLUMN status TINYINT NOT NULL DEFAULT 1`,
  `ALTER TABLE stores ADD COLUMN home_featured TINYINT NOT NULL DEFAULT 0`,
  `ALTER TABLE stores ADD COLUMN layout VARCHAR(16) NULL`,
  `ALTER TABLE stores ADD COLUMN catalog VARCHAR(16) NULL`,
  `ALTER TABLE stores ADD COLUMN catalog_fields VARCHAR(120) NULL`,
  `ALTER TABLE stores ADD COLUMN activity_since VARCHAR(20) NULL`,
  `ALTER TABLE stores ADD COLUMN specialty VARCHAR(120) NULL`,
  `ALTER TABLE stores ADD COLUMN audience VARCHAR(160) NULL`,
  `ALTER TABLE stores ADD COLUMN show_on_platform TINYINT NOT NULL DEFAULT 0`,
  `ALTER TABLE stores ADD COLUMN national_id VARCHAR(30) NULL`,
  `ALTER TABLE stores ADD COLUMN store_phone VARCHAR(24) NULL`,
  `ALTER TABLE stores ADD COLUMN store_email VARCHAR(120) NULL`,
  `ALTER TABLE stores ADD COLUMN contacts VARCHAR(500) NULL`,
  `ALTER TABLE stores ADD COLUMN terms_agreed TINYINT NOT NULL DEFAULT 0`,
  `ALTER TABLE stores ADD COLUMN terms_agreed_at TIMESTAMP NULL`,
  `ALTER TABLE stores ADD COLUMN handle VARCHAR(32) NULL`,
  `CREATE UNIQUE INDEX uniq_store_handle ON stores (handle)`,
  `ALTER TABLE stores ADD COLUMN allow_ads TINYINT NOT NULL DEFAULT 1`,
  `ALTER TABLE stores ADD COLUMN allow_reviews TINYINT NOT NULL DEFAULT 1`,
  `ALTER TABLE stores ADD COLUMN msg_templates TEXT NULL`,
  `ALTER TABLE stores ADD COLUMN hidden_fields VARCHAR(200) NULL`,
  `ALTER TABLE stores ADD COLUMN announce VARCHAR(300) NULL`,
  `ALTER TABLE stores ADD COLUMN product_note VARCHAR(300) NULL`,
  /* بوب أب ترحيب خاص بكل متجر — نص يعدّله المالك وتفعيل/تعطيل مستقل (لا يعتمد
     على إفراغ النص فقط، بخلاف announce) لأن المالك قد يريد إيقافه مؤقتاً دون فقد نصه. */
  `ALTER TABLE stores ADD COLUMN welcome_msg VARCHAR(300) NULL`,
  `ALTER TABLE stores ADD COLUMN welcome_on TINYINT NOT NULL DEFAULT 0`,
  /* العلامة المائية على صور إعلانات المتجر: 'name' اسم المتجر أو 'logo' شعاره (اختيار المالك) */
  `ALTER TABLE stores ADD COLUMN watermark_kind VARCHAR(8) NULL`,
  `ALTER TABLE uploads ADD COLUMN phash VARCHAR(20) NULL`,
  `ALTER TABLE stores ADD COLUMN store_password VARCHAR(255) NULL`,
  `ALTER TABLE stores ADD COLUMN store_username VARCHAR(60) NULL`,
  `CREATE UNIQUE INDEX uniq_store_username ON stores (store_username)`,
  `ALTER TABLE stores ADD COLUMN views INT NOT NULL DEFAULT 0`,
  `ALTER TABLE stores ADD COLUMN sub_until DATETIME NULL`,
  `ALTER TABLE stores ADD COLUMN on_trial TINYINT NOT NULL DEFAULT 0`,
  `ALTER TABLE ads ADD COLUMN expires_at DATETIME NULL`,
  `CREATE INDEX ads_expires_at ON ads (expires_at)`,
  /* فهارس مركّبة لمسار القوائم الساخن: WHERE status,state + ORDER BY bumped_at/created_at
     (كان مسحاً كاملاً + filesort في كل تحميل للرئيسية/الأقسام/القوائم). */
  `CREATE INDEX ads_listing_bumped ON ads (status, state, bumped_at)`,
  `CREATE INDEX ads_listing_created ON ads (status, state, created_at)`,
  /* تسريع فحص «هل شاهد هذا العضو هذا الإعلان» (كان يمسح كل مشاهدات الإعلان). */
  `CREATE INDEX ads_views_ad_user ON ads_views (ads_id, user_id)`,
  `CREATE TABLE IF NOT EXISTS store_visits (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    store_id BIGINT UNSIGNED NOT NULL,
    viewer VARCHAR(64) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX store_visits_store (store_id),
    INDEX store_visits_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `ALTER TABLE store_visits ADD COLUMN source VARCHAR(20) NULL`,
  /* per-store backups (JSON snapshots) — auto (periodic) + manual, owner can restore */
  `CREATE TABLE IF NOT EXISTS store_backups (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    store_id INT NOT NULL,
    kind VARCHAR(10) NOT NULL DEFAULT 'auto',
    data LONGTEXT NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX store_backups_store (store_id),
    INDEX store_backups_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* subscription-expiry reminders: dedupe how many times we've reminded a store
     in the CURRENT sub period (sub_until), at most once per day. */
  /* تقييم منصة تربح بالنجوم — صف واحد لكل زائر/عضو (viewer_key: u{id} للعضو، g{vid} للزائر عبر كوكي trbhh_vid). */
  `CREATE TABLE IF NOT EXISTS platform_reviews (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    viewer_key VARCHAR(64) NOT NULL,
    star TINYINT NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY platform_reviews_viewer (viewer_key)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `ALTER TABLE platform_reviews ADD COLUMN user_id INT NULL`,
  `ALTER TABLE platform_reviews ADD COLUMN note VARCHAR(500) NULL`,
  `CREATE TABLE IF NOT EXISTS store_sub_reminders (
    store_id INT NOT NULL PRIMARY KEY,
    sub_until DATETIME NULL,
    sent INT NOT NULL DEFAULT 0,
    last_sent DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* نفس فكرة store_sub_reminders لكن لـ«عرض المتجر في تربح» (stores.show_until). */
  `CREATE TABLE IF NOT EXISTS store_show_reminders (
    store_id INT NOT NULL PRIMARY KEY,
    show_until DATETIME NULL,
    sent INT NOT NULL DEFAULT 0,
    last_sent DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* نفس الفكرة لكن لكل إعلان على حدة («عرض الإعلان في تربح» — ads.trbhh_until). */
  `CREATE TABLE IF NOT EXISTS ad_show_reminders (
    ad_id BIGINT NOT NULL PRIMARY KEY,
    trbhh_until DATETIME NULL,
    sent INT NOT NULL DEFAULT 0,
    last_sent DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS store_contacts (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    store_id BIGINT UNSIGNED NOT NULL,
    viewer VARCHAR(64) NOT NULL,
    kind VARCHAR(12) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX store_contacts_store (store_id),
    INDEX store_contacts_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  /* ---- store relations ---- */
  `CREATE TABLE IF NOT EXISTS store_offers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    from_store INT NOT NULL,
    to_store INT NOT NULL,
    kind VARCHAR(12) NOT NULL,
    status TINYINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_offer (from_store, to_store, kind)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS store_follows (
    store_id INT NOT NULL, user_id INT NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (store_id, user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS store_reviews (
    id INT AUTO_INCREMENT PRIMARY KEY,
    store_id INT NOT NULL, user_id INT NOT NULL,
    star TINYINT NOT NULL DEFAULT 5, note VARCHAR(500) NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_store_user (store_id, user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS store_warnings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    store_id INT NOT NULL, reason VARCHAR(300) NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* ربط حسابات الشخص الواحد المنفصلة في مجموعة واحدة (نفس المالك). كل حساب
     في مجموعة واحدة عبر group_id — لا دمج بيانات، فقط علاقة «نفس المالك». */
  `CREATE TABLE IF NOT EXISTS account_links (
    user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    group_id BIGINT UNSIGNED NOT NULL,
    linked_by BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX account_links_group (group_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* تفضيل التبديل لكل حساب مرتبط: 'direct' تبديل مباشر، 'confirm' يطلب تأكيداً
     قبل أي إجراء (ذكّرني). الافتراضي 'confirm' للأمان. */
  `ALTER TABLE account_links ADD COLUMN mode VARCHAR(10) NOT NULL DEFAULT 'confirm'`,
  /* حظر عضو لعضو: يمنع المراسلة بين الطرفين (متطلّب سياسات المتاجر للمحتوى
     الذي ينشئه المستخدم — إلى جانب البلاغ). */
  `CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id BIGINT UNSIGNED NOT NULL,
    blocked_id BIGINT UNSIGNED NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (blocker_id, blocked_id),
    INDEX user_blocks_blocked (blocked_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* products the merchant explicitly showcases in the store (independent
     catalog — nothing from the owner's platform ads appears automatically) */
  `CREATE TABLE IF NOT EXISTS store_products (
    store_id INT NOT NULL, ad_id INT NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (store_id, ad_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* two-party ownership transfer: transferee requests, owner approves, admin
     executes. status 0=requested 1=owner-approved 2=completed */
  `CREATE TABLE IF NOT EXISTS store_transfers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    store_id INT NOT NULL,
    from_user INT NOT NULL, to_user INT NOT NULL,
    status TINYINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    approved_at TIMESTAMP NULL, completed_at TIMESTAMP NULL,
    UNIQUE KEY uniq_store_transfer (store_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  /* كوبونات المتجر: رموز خصم يعرضها المتجر لعملائه (التفعيل العام من التحكم). */
  `CREATE TABLE IF NOT EXISTS store_coupons (
    id INT AUTO_INCREMENT PRIMARY KEY,
    store_id INT NOT NULL,
    code VARCHAR(30) NOT NULL,
    discount VARCHAR(80) NOT NULL,
    active TINYINT NOT NULL DEFAULT 1,
    expires_at DATE NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX store_coupons_store (store_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* حالة توفر المنتج: 0 متوفر، 1 نفدت الكمية، 2 طلب مسبق. */
  `ALTER TABLE ads ADD COLUMN stock_state TINYINT NOT NULL DEFAULT 0`,
  /* عروض اليوم: السعر قبل الخصم — إن كان أعلى من السعر يظهر الخصم ويدخل صفحة العروض. */
  `ALTER TABLE ads ADD COLUMN old_price DOUBLE NOT NULL DEFAULT 0`,
  /* ⚠️ عبارة تصحيح «المميّز» أُزيلت من هنا (٢٠٢٦-٠٧-١٥): كانت تعتمد على
     wallet_txns فقط فألغت تمييز إعلانات مدفوعة فعلياً عبر جدول transactions
     القديم (ads_id/status) الذي فات هذا الشرط. لا تُعِد أي تصحيح تلقائي لهذا
     العمود قبل التحقّق الدقيق من مصدر الدفع الحقيقي — انظر docs/FEATURED-INCIDENT.md. */
  /* دوام المتجر: من/إلى (HH:MM) وأيام العمل (أرقام أيام الأسبوع 0=الأحد، مفصولة بفواصل). */
  `ALTER TABLE stores ADD COLUMN hours_from VARCHAR(5) NULL`,
  `ALTER TABLE stores ADD COLUMN hours_to VARCHAR(5) NULL`,
  `ALTER TABLE stores ADD COLUMN hours_days VARCHAR(30) NULL`,
  /* المزادات: مزاد على إعلان (رسم فتح من التحكم) + مزايدات الأعضاء. status 0=مفتوح 1=مغلق */
  `CREATE TABLE IF NOT EXISTS auctions (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    ad_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    start_price INT NOT NULL DEFAULT 0,
    min_step INT NOT NULL DEFAULT 1,
    ends_at DATETIME NOT NULL,
    status TINYINT NOT NULL DEFAULT 0,
    winner_id BIGINT UNSIGNED NULL,
    winner_bid INT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX auctions_open (status, ends_at),
    INDEX auctions_ad (ad_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS bids (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    auction_id BIGINT NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    amount INT NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX bids_auction (auction_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* موظفو المتجر: أعضاء يضيفهم صاحب المتجر برقم الجوال ليضيفوا منتجات باسم المتجر. */
  `CREATE TABLE IF NOT EXISTS store_staff (
    store_id INT NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (store_id, user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* ترقية نص رسالة تأكيد الشحن للصيغة الجديدة — فقط إن كان المحفوظ هو النص
     الافتراضي القديم (تعديلات المدير اليدوية من «النصوص» لا تُمَسّ). */
  `UPDATE site_settings SET v = 'تم تأكيد الشحن وإضافة {amount} ر.س إلى رصيدك ✅ شكراً لاختياركم تربح {name}، نتمنى لكم التوفيق 🎉 بإمكانكم استخدام الرصيد بكافة الوسائل لدعم إعلاناتكم. — الإدارة'
   WHERE k = 'msg_topup_ok' AND v = 'شكراً لثقتك في منصة تربح {name} 🎉 تم إضافة رصيد بمبلغ {amount} ر.س — يمكنك استخدامه في المدفوعات المختلفة. — الإدارة'`,
  /* طلبات تغيير اسم العضو: الاسم يتغيّر بموافقة الإدارة فقط (سبب + مستند إثبات).
     status: 0 معلّق، 1 موافَق، 2 مرفوض — doc = معرف صف uploads للمستند. */
  `CREATE TABLE IF NOT EXISTS name_requests (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    old_name VARCHAR(255) NOT NULL DEFAULT '',
    new_name VARCHAR(255) NOT NULL DEFAULT '',
    reason TEXT NULL,
    doc INT NOT NULL DEFAULT 0,
    status TINYINT NOT NULL DEFAULT 0,
    note VARCHAR(255) NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    decided_at DATETIME NULL,
    INDEX name_requests_user (user_id),
    INDEX name_requests_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* نوع طلب الاسم: user (اسم عضو) أو store (استثناء اسم متجر مشابه). */
  `ALTER TABLE name_requests ADD COLUMN kind VARCHAR(10) NOT NULL DEFAULT 'user'`,
  /* التجديد التلقائي للاشتراك: مفعّل؟ + آخر خطة مدفوعة (monthly/sixmo/yearly) للتجديد بها. */
  `ALTER TABLE stores ADD COLUMN auto_renew TINYINT NOT NULL DEFAULT 0`,
  `ALTER TABLE stores ADD COLUMN sub_plan VARCHAR(10) NULL`,
  /* باقة متجر Plus: اشتراك + عرض في تربح + شارة ⭐ حتى هذا التاريخ. */
  `ALTER TABLE stores ADD COLUMN plus_until DATETIME NULL`,
  /* إيقاف المتجر: السبب وتاريخه/وقته — يُعرضان مع حالة الإيقاف؛ الإيقاف لا يُحفظ بلا سبب. */
  `ALTER TABLE stores ADD COLUMN suspend_reason VARCHAR(300) NULL`,
  `ALTER TABLE stores ADD COLUMN suspend_at DATETIME NULL`,
  /* ---- moderation ---- */
  `ALTER TABLE users ADD COLUMN ban_until DATETIME NULL`,
  `CREATE INDEX users_ban ON users (ban, ban_until)`,
  // مصدر الحظر: 'auto' حظر آلي غير جسيم (تكرار/فئة أقل) — لا يُسقط متجراً معتمداً عند تفعيل درع المتجر ·
  // 'admin' حظر إداري متعمَّد أو محتوى جسيم (غير أخلاقي/صورة إباحية) — يُخفي المتجر · NULL حظر قديم يُعامَل كإداري.
  `ALTER TABLE users ADD COLUMN ban_source VARCHAR(10) NULL`,
  // سبب الحظر وتاريخه/وقته — يُعرضان مع كل حظر (يدوي أو آلي)؛ الحظر اليدوي لا يُحفظ بلا سبب.
  `ALTER TABLE users ADD COLUMN ban_reason VARCHAR(300) NULL`,
  `ALTER TABLE users ADD COLUMN ban_at DATETIME NULL`,
  `ALTER TABLE users ADD COLUMN verify_note VARCHAR(300) NULL`,
  /* التوثيق المدفوع: طلب صاحب المتجر ← موافقة إدارة المتاجر ← خصم الرسوم وتفعيل لمدة أيام.
     status: 0 معلق، 1 نشط (مدفوع)، 2 مرفوض، 3 ملغى (مع استرداد نسبي)، 4 منتهٍ. */
  `CREATE TABLE IF NOT EXISTS verify_orders (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    store_id INT NOT NULL DEFAULT 0,
    fee INT NOT NULL,
    days INT NOT NULL,
    status TINYINT NOT NULL DEFAULT 0,
    note VARCHAR(300) NULL,
    refund INT NOT NULL DEFAULT 0,
    admin_id BIGINT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    decided_at DATETIME NULL,
    expires_at DATETIME NULL,
    INDEX verify_orders_user (user_id),
    INDEX verify_orders_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* تاريخ التوثيق: متى مُنح العضو شارة موثّق (للتدقيق). */
  `ALTER TABLE users ADD COLUMN verified_at DATETIME NULL`,
  /* مبلغ محجوز (رصيد مُجمَّد لطلبات الموافقة المدفوعة): يُحسم من المتاح دون خصم من
     الرصيد، ويُثبَّت خصماً عند الموافقة أو يُعاد للمتاح عند الرفض. */
  `ALTER TABLE users ADD COLUMN reserved INT NOT NULL DEFAULT 0`,
  /* ---- wallet / credit (رصيد) ---- */
  /* عزل إعلانات المتاجر: علامة store_only تُنشأ مع إعلان المتجر فلا يظهر في قوائم تربح إطلاقاً. */
  `ALTER TABLE ads ADD COLUMN store_only TINYINT NOT NULL DEFAULT 0`,
  /* عرض مدفوع في تربح: إعلان متجر يظهر في قوائم تربح حتى هذا التاريخ. */
  `ALTER TABLE ads ADD COLUMN trbhh_until DATETIME NULL`,
  /* Public-platform paid placement lifecycle: independent from moderation/archive fields. */
  `ALTER TABLE ads ADD COLUMN platform_hidden_at DATETIME NULL`,
  `ALTER TABLE ads ADD COLUMN platform_archived_at DATETIME NULL`,
  `ALTER TABLE ads ADD COLUMN platform_last_expiry_notice_at DATETIME NULL`,
  `ALTER TABLE ads ADD COLUMN platform_last_archive_notice_at DATETIME NULL`,
  `ALTER TABLE ads ADD COLUMN platform_package VARCHAR(40) NULL`,
  `ALTER TABLE ads ADD COLUMN platform_amount INT NOT NULL DEFAULT 0`,
  `CREATE INDEX ads_trbhh_until ON ads (trbhh_until)`,
  /* شارة عاجل المدفوعة حتى هذا التاريخ. */
  `ALTER TABLE ads ADD COLUMN urgent_until DATETIME NULL`,
  /* نوع السعر يستخدم عمود price_type القديم (rent/sale/som) — ومدة التأجير عمود جديد. */
  `ALTER TABLE ads ADD COLUMN rent_period VARCHAR(20) NULL`,
  /* تحديث الإعلان (Bump): آخر رفع للأعلى — الترتيب يعتمده عند وجوده. */
  `ALTER TABLE ads ADD COLUMN bumped_at DATETIME NULL`,
  /* بصمة إيصال الشحن (aHash): لكشف تطابق السند مع سند طلب سابق. */
  `ALTER TABLE wallet_topups ADD COLUMN receipt_hash VARCHAR(16) NULL`,
  /* توسيع البصمة إلى بصمة مركّبة أدق (receiptHash: aHash+dHash بدقة 16×16 = 512 بت) —
   *  البصمة القديمة (aHash 8×8 وحدها) كانت تخلط بين مستندات مختلفة بنفس قالب التصميم. */
  `ALTER TABLE wallet_topups MODIFY COLUMN receipt_hash VARCHAR(140) NULL`,
  /* الدفع الإلكتروني: طلب الشحن قد يكون عبر بوابة دفع (source='online') بدل التحويل + الإيصال. */
  `ALTER TABLE wallet_topups ADD COLUMN source VARCHAR(10) NULL`,
  `ALTER TABLE wallet_topups ADD COLUMN provider VARCHAR(20) NULL`,
  `ALTER TABLE wallet_topups ADD COLUMN provider_ref VARCHAR(160) NULL`,
  `ALTER TABLE wallet_topups ADD COLUMN method VARCHAR(20) NULL`,
  `ALTER TABLE wallet_topups ADD COLUMN paid_at DATETIME NULL`,
  `CREATE INDEX wallet_topups_pref ON wallet_topups (provider_ref)`,
  /* إيقاف من صاحب الإعلان: يميّز الموقوف بإرادته عن المنتظر موافقة الإدارة. */
  `ALTER TABLE ads ADD COLUMN paused_by_owner TINYINT NOT NULL DEFAULT 0`,
  /* جدولة النشر: يبقى مخفياً حتى هذا الموعد ثم يُنشر تلقائياً. */
  `ALTER TABLE ads ADD COLUMN publish_at DATETIME NULL`,
  /* عرض المتجر (واجهته ومنتجاته) في رئيسية تربح حتى هذا التاريخ (NULL = بقرار إداري دائم). */
  `ALTER TABLE stores ADD COLUMN show_until DATETIME NULL`,
  /* التنبيهات: تاريخ القراءة — الجديد ملوّن والمقروء يُؤرشف. */
  `ALTER TABLE notfications ADD COLUMN read_at DATETIME NULL`,
  `ALTER TABLE users ADD COLUMN balance INT NOT NULL DEFAULT 0`,
  /* نظام النقاط: رصيد النقاط + سجلها، والإحالة: من دعا هذا العضو. */
  `ALTER TABLE users ADD COLUMN points INT NOT NULL DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN ref_by INT NULL`,
  `CREATE TABLE IF NOT EXISTS point_txns (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    points INT NOT NULL,
    reason VARCHAR(40) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX point_txns_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `ALTER TABLE users ADD COLUMN dup_credit INT NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS wallet_txns (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    amount INT NOT NULL,
    balance_after INT NOT NULL,
    reason VARCHAR(40) NOT NULL,
    note VARCHAR(200) NULL,
    admin_id BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX wallet_txns_user (user_id),
    INDEX wallet_txns_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* member top-up requests: amount + transfer receipt, admin confirms then credits. */
  `CREATE TABLE IF NOT EXISTS wallet_topups (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    amount INT NOT NULL,
    receipt VARCHAR(255) NULL,
    status TINYINT NOT NULL DEFAULT 0,
    note VARCHAR(300) NULL,
    admin_id BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    decided_at DATETIME NULL,
    INDEX wallet_topups_user (user_id),
    INDEX wallet_topups_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* خدمة خاصة ينشئها المدير للعضو؛ يبقى الخصم الفعلي في wallet_txns. */
  `CREATE TABLE IF NOT EXISTS member_service_orders (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    admin_id BIGINT UNSIGNED NOT NULL,
    title VARCHAR(160) NOT NULL,
    description TEXT NULL,
    amount INT NOT NULL,
    starts_at DATETIME NOT NULL,
    ends_at DATETIME NOT NULL,
    accept_until DATETIME NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'pending_acceptance',
    accepted_at DATETIME NULL,
    execution_confirmed_at DATETIME NULL,
    cancelled_at DATETIME NULL,
    cancelled_by VARCHAR(12) NULL,
    cancel_reason VARCHAR(300) NULL,
    debit_txn_id BIGINT NULL,
    refund_txn_id BIGINT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NULL,
    INDEX member_service_orders_user_status (user_id, status),
    INDEX member_service_orders_expiry (status, accept_until)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* site running expenses (admin-entered) — feeds the detailed budget view. */
  `CREATE TABLE IF NOT EXISTS site_expenses (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    label VARCHAR(120) NOT NULL,
    amount INT NOT NULL,
    note VARCHAR(300) NULL,
    spent_at DATE NULL,
    admin_id BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX site_expenses_date (spent_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* web-push subscriptions (per device) — sent when admin enables push. */
  `CREATE TABLE IF NOT EXISTS push_subs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    endpoint VARCHAR(500) NOT NULL,
    p256dh VARCHAR(255) NOT NULL,
    auth VARCHAR(120) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX push_subs_user (user_id),
    INDEX push_subs_endpoint (endpoint(191))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* أجهزة تطبيق iPhone (رمز APNs لكل جهاز) — الجهاز الواحد لعضو واحد: آخر من سجّل الدخول عليه. */
  `CREATE TABLE IF NOT EXISTS apns_devices (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    token VARCHAR(200) NOT NULL,
    sandbox TINYINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY apns_devices_token (token),
    INDEX apns_devices_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* saved searches — member gets notified when a matching ad is published. */
  `CREATE TABLE IF NOT EXISTS saved_searches (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    query VARCHAR(120) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    notified_at DATETIME NULL,
    INDEX saved_searches_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* عدّاد تواصل الإعلان: ضغطات واتساب/اتصال لكل إعلان (مرة لكل زائر/نوع). */
  `CREATE TABLE IF NOT EXISTS ad_contacts (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    ad_id BIGINT UNSIGNED NOT NULL,
    viewer VARCHAR(64) NOT NULL,
    kind VARCHAR(12) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX ad_contacts_ad (ad_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* نظام وقائي: كل خطأ تصيير/انقطاع يعترضه العضو (شاشة «حدث خطأ غير متوقع») يُسجَّل هنا
   *  تلقائياً — رسالة الخطأ ورقمه التعريفي (digest) ورابط الصفحة والعضو (إن كان مسجّلاً)
   *  ومتصفحه — ليكتشف الفريق أي أعطال متكررة قبل أن يبلّغ عنها أحد. */
  `CREATE TABLE IF NOT EXISTS error_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    message VARCHAR(500) NOT NULL,
    digest VARCHAR(64) NULL,
    stack TEXT NULL,
    url VARCHAR(300) NULL,
    user_id BIGINT UNSIGNED NULL,
    user_agent VARCHAR(300) NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX error_log_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* admin activity audit log — who did what and when. */
  `CREATE TABLE IF NOT EXISTS admin_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    admin_id BIGINT UNSIGNED NOT NULL,
    action VARCHAR(60) NOT NULL,
    target VARCHAR(160) NULL,
    note VARCHAR(300) NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX admin_log_admin (admin_id),
    INDEX admin_log_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS dup_attempts (
    user_id BIGINT UNSIGNED NOT NULL,
    count INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS user_strikes (
    user_id BIGINT UNSIGNED NOT NULL,
    kind VARCHAR(16) NOT NULL,
    count INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, kind)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS mod_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    kind VARCHAR(16) NOT NULL,
    category VARCHAR(16) NULL,
    term VARCHAR(160) NULL,
    snippet VARCHAR(300) NULL,
    action VARCHAR(16) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX mod_log_user (user_id),
    INDEX mod_log_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* سجل نشر ثابت — لا يتأثر بحذف الإعلان لاحقاً، فيمنع الحد اليومي/الفاصل
     الزمني من "إعادة التصفير" بحذف الإعلان ونشر آخر بدلاً عنه. */
  `CREATE TABLE IF NOT EXISTS ad_publish_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX ad_publish_log_user (user_id),
    INDEX ad_publish_log_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* سجل محاولات نشر الإعلان ونتيجتها (للتشخيص): المرحلة والنتيجة فقط، بلا نص الإعلان. */
  `CREATE TABLE IF NOT EXISTS ad_attempts (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    stage VARCHAR(20) NOT NULL,
    outcome VARCHAR(300) NOT NULL,
    dest VARCHAR(10) NOT NULL DEFAULT '',
    bytes INT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX ad_attempts_user (user_id),
    INDEX ad_attempts_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  /* ---- roles & permissions ---- */
  `CREATE TABLE IF NOT EXISTS admin_perms (
    user_id BIGINT UNSIGNED NOT NULL,
    perm VARCHAR(40) NOT NULL,
    PRIMARY KEY (user_id, perm)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS admin_roles (
    user_id BIGINT UNSIGNED NOT NULL,
    role VARCHAR(20) NOT NULL,
    PRIMARY KEY (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS role_perms (
    role VARCHAR(20) NOT NULL,
    perm VARCHAR(40) NOT NULL,
    PRIMARY KEY (role, perm)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  /* ---- settings / word filters ---- */
  `CREATE TABLE IF NOT EXISTS site_settings (
    k VARCHAR(60) NOT NULL PRIMARY KEY,
    v TEXT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* القيم الطويلة (جدول حملات الشحن JSON، حسابات البنوك المتعددة، النصوص) كانت
     تُبتر أو يفشل حفظها في VARCHAR(255) — توسعة العمود إلى TEXT. */
  `ALTER TABLE site_settings MODIFY v TEXT NULL`,
  `CREATE TABLE IF NOT EXISTS banned_words (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    word VARCHAR(100) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* كلمات/جمل ممنوعة في أسماء الأعضاء والمتاجر (قائمة مستقلة عن حجب المحتوى):
     الجملة تُمنع مجتمعةً فقط — «الملك سلمان» ممنوعة بينما «سلمان» وحدها مقبولة. */
  `CREATE TABLE IF NOT EXISTS name_words (
    id INT AUTO_INCREMENT PRIMARY KEY,
    word VARCHAR(120) NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS guard_words (
    id INT AUTO_INCREMENT PRIMARY KEY,
    category VARCHAR(12) NOT NULL,
    word VARCHAR(120) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* جُمل مسموحة تُستثنى من التشفير رغم احتوائها كلمة ممنوعة (مثل «وايت سكس»). */
  `CREATE TABLE IF NOT EXISTS allowed_phrases (
    id INT AUTO_INCREMENT PRIMARY KEY,
    phrase VARCHAR(160) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* الإعلانات المُشفَّرة (محتوى مشكوك فيه نُشر قيد المراجعة) — نص الكلمات المكشوفة للإدارة. */
  `ALTER TABLE ads ADD COLUMN flag_terms VARCHAR(400) NULL`,
  `ALTER TABLE classified_ads ADD COLUMN flag_terms VARCHAR(400) NULL`,

  /* ---- member preferences & media ---- */
  `CREATE TABLE IF NOT EXISTS member_interests (
    user_id BIGINT UNSIGNED NOT NULL,
    category_id INT NOT NULL,
    PRIMARY KEY (user_id, category_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS user_area (
    user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    area_id INT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS ad_media (
    ad_id BIGINT UNSIGNED NOT NULL,
    kind VARCHAR(10) NOT NULL,
    path VARCHAR(255) NOT NULL,
    PRIMARY KEY (ad_id, kind)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS member_seen (
    user_id BIGINT UNSIGNED NOT NULL,
    kind VARCHAR(16) NOT NULL,
    seen_id BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, kind)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  /* ---- auth / chat ---- */
  `CREATE TABLE IF NOT EXISTS password_otps (
    phone VARCHAR(20) NOT NULL PRIMARY KEY,
    code VARCHAR(6) NOT NULL,
    expires_at DATETIME NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    last_sent DATETIME NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  /* Public registration is deliberately separate from password reset: no user
     exists until this short-lived intent has passed OTP verification. */
  `CREATE TABLE IF NOT EXISTS registration_intents (
    phone VARCHAR(20) NOT NULL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    ref_by BIGINT UNSIGNED NULL,
    code VARCHAR(6) NOT NULL,
    expires_at DATETIME NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    last_sent DATETIME NOT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS international_registration_requests (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    country VARCHAR(100) NOT NULL,
    name VARCHAR(120) NOT NULL,
    phone VARCHAR(40) NOT NULL,
    email VARCHAR(160) NOT NULL,
    reason VARCHAR(500) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    review_note VARCHAR(300) NULL,
    reviewed_by BIGINT UNSIGNED NULL,
    reviewed_at DATETIME NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX international_registration_status_created (status, created_at),
    INDEX international_registration_phone (phone),
    INDEX international_registration_email (email)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS chat_typing (
    user_id INT NOT NULL,
    peer_id INT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, peer_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  /* ---- classified ads (smart-designer cards) ---- */
  `CREATE TABLE IF NOT EXISTS classified_ads (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NULL,
    title VARCHAR(255) NULL,
    body TEXT NULL,
    image VARCHAR(255) NULL,
    phone VARCHAR(40) NULL,
    whatsapp VARCHAR(40) NULL,
    link VARCHAR(500) NULL,
    theme TINYINT NOT NULL DEFAULT 0,
    status TINYINT NOT NULL DEFAULT 1,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    content_pos VARCHAR(10) NOT NULL DEFAULT 'bottom',
    text_align VARCHAR(10) NOT NULL DEFAULT 'right',
    font_size VARCHAR(4) NOT NULL DEFAULT 'md',
    bold TINYINT NOT NULL DEFAULT 1,
    pattern VARCHAR(10) NOT NULL DEFAULT 'none',
    accent VARCHAR(10) NOT NULL DEFAULT 'none',
    views INT NOT NULL DEFAULT 0,
    clicks INT NOT NULL DEFAULT 0,
    layout VARCHAR(8) NOT NULL DEFAULT 'auto',
    expires_at DATETIME NULL,
    PRIMARY KEY (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `ALTER TABLE classified_ads ADD COLUMN content_pos VARCHAR(10) NOT NULL DEFAULT 'bottom'`,
  `ALTER TABLE classified_ads ADD COLUMN text_align VARCHAR(10) NOT NULL DEFAULT 'right'`,
  `ALTER TABLE classified_ads ADD COLUMN font_size VARCHAR(4) NOT NULL DEFAULT 'md'`,
  `ALTER TABLE classified_ads ADD COLUMN bold TINYINT NOT NULL DEFAULT 1`,
  `ALTER TABLE classified_ads ADD COLUMN pattern VARCHAR(10) NOT NULL DEFAULT 'none'`,
  `ALTER TABLE classified_ads ADD COLUMN accent VARCHAR(10) NOT NULL DEFAULT 'none'`,
  `ALTER TABLE classified_ads ADD COLUMN views INT NOT NULL DEFAULT 0`,
  `ALTER TABLE classified_ads ADD COLUMN clicks INT NOT NULL DEFAULT 0`,
  `ALTER TABLE classified_ads ADD COLUMN layout VARCHAR(8) NOT NULL DEFAULT 'auto'`,
  `ALTER TABLE classified_ads ADD COLUMN expires_at DATETIME NULL`,
  `ALTER TABLE classified_ads ADD COLUMN publish_at DATETIME NULL`,
  // عزل بالهوية: كل مبوّب يُنسب لهوية ناشره (profile_id) — القديم NULL يتبع الهوية الافتراضية
  `ALTER TABLE classified_ads ADD COLUMN profile_id BIGINT NULL`,
  /* إيقاف من صاحب المبوّب: يميّزه عن إيقاف الإدارة فلا يعيد المالك نشر ما أوقفته الإدارة. */
  `ALTER TABLE classified_ads ADD COLUMN paused_by_owner TINYINT NOT NULL DEFAULT 0`,
  // عزل المفضّلة بالهوية: كل حفظ يُنسب للهوية التي حفظت (القديم NULL يتبع الافتراضية)
  `ALTER TABLE favorites ADD COLUMN profile_id BIGINT NULL`,
  `CREATE TABLE IF NOT EXISTS classified_views (
    ad_id BIGINT UNSIGNED NOT NULL,
    viewer VARCHAR(64) NOT NULL,
    PRIMARY KEY (ad_id, viewer)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  /* ---- account deletion (Google Play data-safety requirement) ---- */
  `CREATE TABLE IF NOT EXISTS deletion_requests (
    id INT AUTO_INCREMENT PRIMARY KEY,
    phone VARCHAR(24) NOT NULL,
    name VARCHAR(120) NULL,
    note VARCHAR(500) NULL,
    status TINYINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  /* ---- legacy-table amendments ---- */
  `ALTER TABLE repord_ads ADD COLUMN response TEXT NULL`,
  `ALTER TABLE repord_ads ADD COLUMN responded_at TIMESTAMP NULL`,
  // معالجة البلاغ: إجراء إجباري (حظر/حذف/تجاهل) يُغلق البلاغ ويُرسل رسالة للمُبلِّغ ولصاحب الإعلان
  `ALTER TABLE repord_ads ADD COLUMN status TINYINT NOT NULL DEFAULT 0`,
  `ALTER TABLE repord_ads ADD COLUMN action VARCHAR(16) NULL`,
  `ALTER TABLE repord_ads ADD COLUMN handled_at TIMESTAMP NULL`,
  `ALTER TABLE repord_ads ADD COLUMN handled_by BIGINT UNSIGNED NULL`,
  // مراجعة حظر آلي: فك الحظر أو الإبقاء عليه — يُغلق تنبيه «حظر آلي جديد» في لوحة الإدارة
  `ALTER TABLE mod_log ADD COLUMN reviewed_at TIMESTAMP NULL`,
  // الإعلان المرتبط بالحدث (الإعلان الأصلي المطابق في حالة التكرار، أو إعلان البلاغ) — لعرضه عند اتخاذ القرار
  `ALTER TABLE mod_log ADD COLUMN ad_id BIGINT UNSIGNED NULL`,
  `ALTER TABLE chats MODIFY message TEXT`,
  /* نشر إعلان ببصور كان يمسح كامل جدولي uploads/photos بلا فهرس عند فحص
     التكرار بالصور وجلب صور كل إعلان — كل صفحة إعلان وكل نشر يمرّان من هنا. */
  `CREATE INDEX uploads_user_type ON uploads (user_id, type)`,
  `CREATE INDEX photos_other_id ON photos (other_id)`,
  // مواضيع النقاش كانت بلا صاحب مسجَّل إطلاقاً — يمنع كشف تكرار نفس العضو لموضوعه
  `ALTER TABLE debates ADD COLUMN user_id INT NULL`,
  /* تصنيف ذكي محلي للإعلانات: 0 = عيّنه المصنّف الآلي وبانتظار مراجعة الإدارة،
     1 = اختاره العضو صراحةً أو اعتمدته الإدارة (لا حاجة لمراجعة). */
  `ALTER TABLE ads ADD COLUMN cat_reviewed TINYINT NOT NULL DEFAULT 1`,
  `CREATE INDEX ads_cat_reviewed ON ads (cat_reviewed)`,
  /* ---- نظام هويات النشر المتعددة تحت دخول واحد (profiles) ----
     كل هوية تتبع مستخدماً (user_id): شخصية أو متجر، ببياناتها الظاهرة المستقلة. */
  `CREATE TABLE IF NOT EXISTS profiles (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    type VARCHAR(10) NOT NULL DEFAULT 'personal',
    store_id BIGINT UNSIGNED NULL,
    name VARCHAR(120) NULL,
    phone VARCHAR(24) NULL,
    whatsapp VARCHAR(24) NULL,
    email VARCHAR(120) NULL,
    handle VARCHAR(32) NULL,
    avatar INT NOT NULL DEFAULT 0,
    color VARCHAR(9) NULL,
    status TINYINT NOT NULL DEFAULT 1,
    is_default TINYINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX profiles_user (user_id),
    INDEX profiles_store (store_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE UNIQUE INDEX uniq_profile_handle ON profiles (handle)`,
  // قالب الهوية: يُطبَّق على الموقع (data-theme) عند تفعيل الهوية للتفريق البصري
  `ALTER TABLE profiles ADD COLUMN theme VARCHAR(16) NULL`,
  // اشتراك الهوية الإضافية: نهاية الاشتراك الشهري المدفوع (التجربة تُحتسب من created_at)
  `ALTER TABLE profiles ADD COLUMN paid_until DATETIME NULL`,
  // اشتراك باقات الهويات الموحّدة على مستوى العضو: نهاية الاشتراك + عدد الحسابات الممنوحة + اسم الباقة
  `ALTER TABLE users ADD COLUMN identity_paid_until DATETIME NULL`,
  `ALTER TABLE users ADD COLUMN identity_accounts INT NOT NULL DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN identity_plan VARCHAR(24) NULL`,
  // الإعلان يحمل هوية نشره — null = إعلان قديم يُنسب لهوية صاحبه الافتراضية عند العرض
  `ALTER TABLE ads ADD COLUMN profile_id BIGINT NULL`,
  `CREATE INDEX ads_profile_id ON ads (profile_id)`,
  // التعليق/التقييم يحمل هوية كاتبه أيضاً (يُعرض باسمها) — null = هوية افتراضية
  `ALTER TABLE comments ADD COLUMN profile_id BIGINT NULL`,
  `ALTER TABLE reviews ADD COLUMN profile_id BIGINT NULL`,
  // تقييم متعدّد المعايير لكل إعلان (تجارب العملاء): مطابقة الواقع/المصداقية/الجودة/التواصل
  `ALTER TABLE review_ads ADD COLUMN star_match TINYINT NULL`,
  `ALTER TABLE review_ads ADD COLUMN star_trust TINYINT NULL`,
  `ALTER TABLE review_ads ADD COLUMN star_quality TINYINT NULL`,
  `ALTER TABLE review_ads ADD COLUMN star_comm TINYINT NULL`,
  `ALTER TABLE review_ads ADD COLUMN profile_id BIGINT NULL`,
  `ALTER TABLE review_ads ADD COLUMN recommend TINYINT NULL`,
  // صفقة موثّقة: أكّد المُقيّم أنه تعامل مع البائع فعلاً
  `ALTER TABLE review_ads ADD COLUMN verified_deal TINYINT NULL`,
  // دمج الحسابات: حساب قديم دُمج في حساب موحّد → معرّف الحساب الأساسي (يُمنع دخوله)
  `ALTER TABLE users ADD COLUMN merged_into BIGINT NULL`,
  // أرشفة الحساب تحفظ حقوقه وسجله وتمنع ظهوره/دخوله دون خلطها بالحظر.
  `ALTER TABLE users ADD COLUMN archived_at DATETIME NULL`,
  `ALTER TABLE users ADD COLUMN archived_by BIGINT UNSIGNED NULL`,
  `ALTER TABLE users ADD COLUMN archive_reason VARCHAR(300) NULL`,
  `CREATE INDEX users_archived_at ON users (archived_at)`,
  // توثيق الحساب الرئيسي (تأكيد الجوال برمز) قبل ربط بقية الحسابات — «تم التحقق»
  `ALTER TABLE users ADD COLUMN primary_verified TINYINT NOT NULL DEFAULT 0`,
  // Wallet precision is added in parallel; data conversion is explicit in wallet-money-migration.
  `ALTER TABLE users ADD COLUMN balance_halala INT NULL`,
  `ALTER TABLE users ADD COLUMN reserved_halala INT NULL`,
  `ALTER TABLE wallet_txns ADD COLUMN amount_halala INT NULL`,
  `ALTER TABLE wallet_txns ADD COLUMN balance_after_halala INT NULL`,
  `ALTER TABLE wallet_txns ADD COLUMN money_ref VARCHAR(80) NULL`,
  `CREATE INDEX wallet_txns_money_ref ON wallet_txns (money_ref)`,
  `ALTER TABLE wallet_topups ADD COLUMN amount_halala INT NULL`,
  `ALTER TABLE member_service_orders ADD COLUMN amount_halala INT NULL`,
  `ALTER TABLE member_service_orders ADD COLUMN allow_member_cancel TINYINT NOT NULL DEFAULT 1`,
  `ALTER TABLE member_service_orders ADD COLUMN allow_member_refund TINYINT NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS wallet_money_migrations (
    name VARCHAR(60) PRIMARY KEY,
    completed_at TIMESTAMP NULL,
    report TEXT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS wallet_bank_accounts (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    holder_name VARCHAR(160) NOT NULL,
    iban VARCHAR(34) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    verified_at DATETIME NULL,
    INDEX wallet_bank_accounts_user_status (user_id, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS wallet_withdrawal_requests (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    bank_account_id BIGINT NOT NULL,
    amount_halala INT NOT NULL,
    fee_halala INT NOT NULL,
    net_halala INT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    money_ref VARCHAR(80) NOT NULL,
    bank_ref VARCHAR(160) NULL,
    proof VARCHAR(255) NULL,
    admin_id BIGINT UNSIGNED NULL,
    note VARCHAR(300) NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    decided_at DATETIME NULL,
    paid_at DATETIME NULL,
    cancelled_at DATETIME NULL,
    UNIQUE INDEX wallet_withdrawals_money_ref (money_ref),
    INDEX wallet_withdrawals_user_status (user_id, status),
    INDEX wallet_withdrawals_status_created (status, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  /* سجل إصلاحات «طبيب المنصة» مع نقطة تراجع: كل إصلاح يُخزَّن قبل/بعد (JSON) ليُسترجَع. */
  `CREATE TABLE IF NOT EXISTS admin_fix_log (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    fix_key VARCHAR(64) NOT NULL,
    title VARCHAR(200) NOT NULL DEFAULT '',
    before_json MEDIUMTEXT NULL,
    after_json MEDIUMTEXT NULL,
    affected INT NOT NULL DEFAULT 0,
    reversible TINYINT NOT NULL DEFAULT 0,
    actor BIGINT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    undone_at DATETIME NULL,
    INDEX admin_fix_log_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

let syncPromise: Promise<void> | null = null;

async function run(): Promise<void> {
  // Snapshot the existing columns & indexes up front so we NEVER issue an
  // `ADD COLUMN`/`CREATE INDEX` that already exists. Prisma logs `prisma:error`
  // to stdout for a failing raw query even when we `.catch()` it — so the only
  // way to keep boot logs clean is to not run the doomed statement at all.
  const colRows = await prisma
    .$queryRawUnsafe<{ t: string; c: string }[]>(
      `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()`,
    )
    .catch(() => [] as { t: string; c: string }[]);
  const idxRows = await prisma
    .$queryRawUnsafe<{ t: string; i: string }[]>(
      `SELECT TABLE_NAME AS t, INDEX_NAME AS i FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()`,
    )
    .catch(() => [] as { t: string; i: string }[]);
  const colSet = new Set(colRows.map((r) => `${r.t.toLowerCase()}.${r.c.toLowerCase()}`));
  const idxSet = new Set(idxRows.map((r) => `${r.t.toLowerCase()}.${r.i.toLowerCase()}`));
  const tableSet = new Set([...colSet].map((k) => k.split('.')[0]));

  for (const sql of STATEMENTS) {
    const addCol = sql.match(/^ALTER TABLE\s+(\w+)\s+ADD COLUMN\s+(\w+)/i);
    if (addCol && colSet.has(`${addCol[1].toLowerCase()}.${addCol[2].toLowerCase()}`)) continue;
    const addIdx = sql.match(/^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(\w+)\s+ON\s+(\w+)/i);
    if (addIdx && idxSet.has(`${addIdx[2].toLowerCase()}.${addIdx[1].toLowerCase()}`)) continue;
    const createTbl = sql.match(/^CREATE TABLE IF NOT EXISTS\s+(\w+)/i);

    // Best-effort: anything still failing (e.g. a legacy table truly absent) stays silent.
    await prisma.$executeRawUnsafe(sql).catch(() => {});

    // Keep the local sets in sync so later statements see what we just created.
    if (addCol) colSet.add(`${addCol[1].toLowerCase()}.${addCol[2].toLowerCase()}`);
    if (addIdx) idxSet.add(`${addIdx[2].toLowerCase()}.${addIdx[1].toLowerCase()}`);
    // A freshly created table: learn its columns so its follow-up (legacy) ADD
    // COLUMN migrations are skipped instead of erroring on a clean install.
    if (createTbl && !tableSet.has(createTbl[1].toLowerCase())) {
      tableSet.add(createTbl[1].toLowerCase());
      const rows = await prisma
        .$queryRawUnsafe<{ c: string }[]>(
          `SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
          createTbl[1],
        )
        .catch(() => [] as { c: string }[]);
      for (const r of rows) colSet.add(`${createTbl[1].toLowerCase()}.${r.c.toLowerCase()}`);
    }
  }

  // This reviewed index-only migration must be verified, never swallowed.
  await ensureFinanceTaxRevisionIndexes(prisma);
  await backfillDupModLogAdIds();
  await backfillAdBanAction();
  await backfillAccountDeletedAction();
  await backfillLegacyReceiptHashes();
  await backfillLegacyNotificationReadAt();
  await backfillDomainVerificationAccess();
  await widenCjHighlightLabel();
  await normalizeAdStoreOnly();
  await seedCjSupplier();
  // ملاحظة: بذر الأقسام الافتراضية لم يعد يعمل عند الإقلاع (أُزيل من المسار الحرج)؛
  // يُنفَّذ عند الحاجة يدوياً عبر scripts/seed-ad-categories.cjs من الخادم.
}

/**
 * توسعة عمود cj_products.highlight_label إلى VARCHAR(80) مرّة واحدة فقط وعند الحاجة
 * (التثبيتات القديمة التي أنشأته بعرض ٤٠). كان تنفيذ MODIFY بلا شرط في كل إقلاع يُعيد
 * بناء الجدول ويُبطئ/يُعلّق البدء على الجداول الكبيرة. هنا نفحص الطول أولاً فلا نلمسه إن
 * كان ٨٠ بالفعل.
 */
async function widenCjHighlightLabel(): Promise<void> {
  const rows = await prisma.$queryRawUnsafe<{ len: number | null }[]>(
    `SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cj_products' AND COLUMN_NAME='highlight_label'`,
  ).catch(() => [] as { len: number | null }[]);
  const len = Number(rows?.[0]?.len ?? 0);
  if (len > 0 && len < 80) {
    await prisma.$executeRawUnsafe(`ALTER TABLE cj_products MODIFY COLUMN highlight_label VARCHAR(80) NOT NULL DEFAULT ''`).catch(() => {});
  }
}


/**
 * إصلاح حاسم لمرة واحدة: عمود ads.store_only. إن أُضيف العمود سابقاً كـ«يقبل NULL»
 * (تثبيت/ترقيع قديم بلا DEFAULT)، فإن كل إعلانات الأعضاء القديمة تحمل store_only=NULL،
 * وشرط ظهور الرئيسية «store_only = 0» لا يطابق NULL في SQL — فتختفي كل إعلانات الأعضاء
 * ولا يظهر إلا منتجات المتاجر المدفوعة. نحوّل كل NULL إلى 0 ثم نثبّت العمود NOT NULL
 * DEFAULT 0 ليستحيل تكرارها. مَحروس بفحص IS_NULLABLE: لا يلمس أي تثبيت سليم أصلاً.
 */
async function normalizeAdStoreOnly(): Promise<void> {
  const rows = await prisma.$queryRawUnsafe<{ nullable: string }[]>(
    `SELECT IS_NULLABLE AS nullable FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='ads' AND COLUMN_NAME='store_only'`,
  ).catch(() => [] as { nullable: string }[]);
  if (String(rows?.[0]?.nullable ?? '').toUpperCase() !== 'YES') return; // سليم بالفعل — لا شيء
  await prisma.$executeRawUnsafe(`UPDATE ads SET store_only=0 WHERE store_only IS NULL`).catch(() => {});
  await prisma.$executeRawUnsafe(`ALTER TABLE ads MODIFY COLUMN store_only TINYINT NOT NULL DEFAULT 0`).catch(() => {});
  await bustAdCachesSafely();
}

/** تفريغ ذاكرة قوائم الإعلانات بأمان بعد إصلاح بيانات يؤثر على ظهورها (إن توفّر redis). */
async function bustAdCachesSafely(): Promise<void> {
  await import('../lib/data').then((m) => m.bustAdCaches()).catch(() => {});
}

/** بذرة لمرة واحدة: مورد نظام «CJdropshipping» ليظهر ضمن قائمة الموردين مثل بقية
 *  الموردين، وتُنسب إليه منتجات CJ المستوردة لاحقاً (للتسوية/الفوترة خارج الموقع).
 *  idempotent — لا يُنشأ إن وُجد مورد بهذا الاسم. قراءة فقط: api_enabled=0 (لا شراء آلي). */
async function seedCjSupplier(): Promise<void> {
  await prisma.$executeRawUnsafe(
    `INSERT INTO commerce_suppliers (name, contact_name, notes, api_credential_ref, active, api_enabled)
     SELECT 'CJdropshipping', 'CJ API',
            'مورد تكامل CJdropshipping — قراءة فقط حالياً (لا شراء). تصفّح واستيراد المنتجات من لوحة CJ.',
            'CJ_API_KEY', 1, 0
     FROM DUAL
     WHERE NOT EXISTS (SELECT 1 FROM commerce_suppliers WHERE name = 'CJdropshipping')`,
  ).catch(() => {});
}

/** ترقيع لمرة واحدة: سجلات التكرار الآلي القديمة (قبل إضافة عمود ad_id) خزّنت
 *  رقم الإعلان الأصلي داخل نص المقتطف («مكرّر مع #123 ...») — نستخرجه رجعياً
 *  ليعمل زر «عرض الإعلان» حتى على الحوادث السابقة. لا تأثير على سجلات مكتملة أصلاً. */
async function backfillDupModLogAdIds(): Promise<void> {
  const rows = await prisma.mod_log.findMany({
    where: { ad_id: null, kind: { in: ['duplicate', 'duplicate_cross'] }, snippet: { not: null } },
    select: { id: true, snippet: true },
  }).catch(() => []);
  for (const r of rows) {
    const m = r.snippet?.match(/#(\d+)/);
    if (!m) continue;
    await prisma.mod_log.update({ where: { id: r.id }, data: { ad_id: BigInt(m[1]) } }).catch(() => {});
  }
}

/** ترقيع لمرة واحدة: سجلات «حظر إعلان نهائياً» (زر الحظر المباشر لإعلان مخالف)
 *  كانت تُخزَّن بـ action='banned' — نفس قيمة حظر الحساب — فتظهر خطأً في صندوق
 *  «حظر آلي بانتظار المراجعة» رغم أنه لا يوجد حساب محظور لفكّه أو الإبقاء عليه؛
 *  الإعلان نفسه محذوف نهائياً بالفعل (إجراء إداري مباشر مكتمل). نصحّحها لـ 'ad_banned'. */
async function backfillAdBanAction(): Promise<void> {
  await prisma.mod_log.updateMany({
    where: { action: 'banned', kind: 'content', snippet: { startsWith: 'حظر إعلان نهائياً:' } },
    data: { action: 'ad_banned' },
  }).catch(() => {});
}

/** ترقيع لمرة واحدة: سجلات حذف حساب (بطلب صاحبه) كانت تُخزَّن أيضاً بـ action='banned'
 *  لنفس السبب — لا حظر إشرافي فعلي يحتاج مراجعة على حساب مموَّه ومقفل نهائياً. */
async function backfillAccountDeletedAction(): Promise<void> {
  await prisma.mod_log.updateMany({
    where: { action: 'banned', kind: 'account', snippet: 'account deleted at owner request' },
    data: { action: 'account_deleted' },
  }).catch(() => {});
}

/** ترقيع لمرة واحدة: بصمات إيصالات الشحن القديمة (aHash 8×8 وحدها، 16 حرفاً) تُصفَّر
 *  لتُعاد حسابتها تلقائياً بالبصمة المركّبة الأدق الجديدة (128 حرفاً) — لا تُقارَن بصمة
 *  قديمة بأخرى جديدة (طولان مختلفان) فيبقى الكشف غير فعّال لولا هذا الترقيع. */
async function backfillLegacyReceiptHashes(): Promise<void> {
  await prisma.$executeRawUnsafe(
    `UPDATE wallet_topups SET receipt_hash = NULL WHERE receipt_hash IS NOT NULL AND receipt_hash != '-' AND CHAR_LENGTH(receipt_hash) < 100`,
  ).catch(() => {});
}

/** ترقيع لمرة واحدة: إضافة عمود notfications.read_at جعلت كل الإشعارات القديمة بـ
 *  read_at=NULL، فظهرت كأنها «جديدة» (بعضها قبل سنتين). نؤرشفها مرّة واحدة (read_at=
 *  تاريخ الإنشاء) لكل إشعار غير مقروء أقدم من يومين وقت الترقيع، ونحفظ علامة في
 *  site_settings كي لا يتكرّر فيؤرشف الإشعارات الجديدة الحقيقية لاحقاً. */
async function backfillLegacyNotificationReadAt(): Promise<void> {
  const done = await prisma.site_settings.findUnique({ where: { k: 'notif_readat_backfilled' } }).catch(() => null);
  if (done) return;
  await prisma.$executeRawUnsafe(
    `UPDATE notfications SET read_at = COALESCE(created_at, UTC_TIMESTAMP()) WHERE read_at IS NULL AND (created_at IS NULL OR created_at < UTC_TIMESTAMP() - INTERVAL 2 DAY)`,
  ).catch(() => {});
  await prisma.site_settings.upsert({ where: { k: 'notif_readat_backfilled' }, create: { k: 'notif_readat_backfilled', v: '1' }, update: { v: '1' } }).catch(() => {});
}

/** ترقيع لمرة واحدة: رمز إثبات ملكية النطاق كان حقلاً داخل «الإعدادات» ثم صار صفحة بصلاحية
 *  مستقلة (domain_verification). كل دور كان يملك صلاحية الإعدادات يأخذ ما يقابلها حتى لا
 *  يفقد أحد ما كان بيده. العلامة تُحفظ بعد النجاح فقط، فسحب الصلاحية لاحقاً من الإدارة يبقى. */
async function backfillDomainVerificationAccess(): Promise<void> {
  const flag = 'access_domain_verification_backfilled';
  try {
    if (await prisma.site_settings.findUnique({ where: { k: flag } })) return;
    for (const action of ['view', 'manage_settings']) {
      await prisma.$executeRawUnsafe(
        `INSERT IGNORE INTO access_role_permissions(role_id,permission) SELECT role_id, ? FROM access_role_permissions WHERE BINARY permission = ?`,
        `domain_verification:${action}`, `settings:${action}`,
      );
    }
    await prisma.site_settings.upsert({ where: { k: flag }, create: { k: flag, v: '1' }, update: { v: '1' } });
  } catch { /* جداول الصلاحيات لم تُهيَّأ بعد: يُعاد عند الإقلاع القادم */ }
}

/** Idempotent schema sync — shared promise so concurrent callers run it once. */
export function ensureSchema(): Promise<void> {
  if (!syncPromise) {
    syncPromise = run().catch((e) => {
      syncPromise = null; // allow retry on a later call
      throw e;
    });
  }
  return syncPromise;
}
