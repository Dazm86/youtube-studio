// ۲۰۲۶-۱۲-۲۰ — منطقِ خالصِ «ویدیویِ outlier»: ویدیویی که بازدیدش چند برابرِ اندازه‌ی
// کانالش (تعدادِ سابسکرایبر) باشه = موضوع به‌خودیِ‌خود جذاب بوده، نه قدرتِ کانال.
// این همون کاری‌ه که ابزارهایی مثلِ Nexlev/1of10 می‌کنن، این‌جا با داده‌ی رایگانِ
// YouTube Data API (videos.list + channels.list = هر کدوم ۱ واحدِ سهمیه).

const MIN_VIEWS = 2000;
const MAX_SUBS = 100_000;
const MIN_RATIO = 5;

export function outlierRatio(views, subscribers) {
  const v = Number(views);
  const s = Number(subscribers);
  if (!Number.isFinite(v) || !Number.isFinite(s) || s < 0) return null;
  return v / Math.max(s, 1000); // کانال‌هایِ خیلی کوچک رو یک‌دست «۱۰۰۰» حساب کن تا نسبت منفجر نشه
}

/**
 * از آیتم‌هایِ {views, subscribers, ...} فقط outlierهایِ واقعی رو برمی‌گردونه.
 */
export function pickOutliers(items, { minViews = MIN_VIEWS, maxSubs = MAX_SUBS, minRatio = MIN_RATIO, limit = 5 } = {}) {
  return (items || [])
    .filter((it) => it && it.subscribers != null && it.subscribers <= maxSubs && it.views >= minViews)
    .map((it) => ({ ...it, outlierRatio: outlierRatio(it.views, it.subscribers) }))
    .filter((it) => it.outlierRatio != null && it.outlierRatio >= minRatio)
    .sort((a, b) => b.outlierRatio - a.outlierRatio)
    .slice(0, limit);
}

/**
 * پاداشِ ۰..۶ به امتیازِ رشدِ بازدید: ratio ≤ ۲ → ۰، ratio ≥ ۲۰ → ۶.
 */
export function outlierBonus(items) {
  const ratios = (items || [])
    .filter((it) => it && it.outlierRatio != null && it.views >= MIN_VIEWS)
    .map((it) => it.outlierRatio);
  if (ratios.length === 0) return 0;
  const best = Math.max(...ratios);
  if (best <= 2) return 0;
  const norm = Math.min(1, Math.max(0, (Math.log10(best) - 0.3) / 0.9));
  return Math.round(norm * 6);
}

/**
 * عنوانِ ویدیو → «موضوعِ خام»: ایموجی، هشتگ، «| نامِ کانال»، براکت‌هایِ تبلیغاتی حذف.
 */
export function cleanVideoTitle(title) {
  return String(title || "")
    .replace(/#\w+/g, " ")
    .replace(/[\[(【][^\])】]{0,40}[\])】]/g, " ")
    .replace(/\s[|\-–—]\s[^|\-–—]{2,40}$/, " ")
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}
