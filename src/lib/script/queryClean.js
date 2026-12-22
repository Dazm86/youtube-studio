// src/lib/script/queryClean.js — پاک‌سازیِ کلیدواژه‌هایِ تصویریِ AI (خالص)
//
export const CALM_BACKDROPS = [
  "soft light bokeh",
  "calm water surface",
  "slow clouds sky",
  "morning light window",
  "gentle leaves breeze",
  "warm candle flame",
];

// کلماتی که تقریباً همیشه فوتیجِ بی‌ربط/تاریخ‌دار/برند می‌آرن
const RISKY_QUERY_WORDS = new Set([
  "money", "cash", "dollar", "dollars", "currency", "bills", "banknote", "banknotes", "coins",
  "calendar", "calendars", "year", "years", "date", "dates", "newyear", "logo", "brand", "trophy",
  "cheese", "jar", "car", "dashboard", "casino", "gambling",
  // ۲۰۲۶-۱۲-۲۱ — ویدیوی دوم: مردی با چیزی تو دهنش (شبیه سیگار)، زنِ غمگین در تاریکی،
  // بوسه‌ی عاشقانه — برایِ محتوایِ آرام‌بخش نامناسب
  "smoke", "smoking", "cigarette", "cigar", "vape", "kiss", "kissing", "couple", "romantic",
  "cry", "crying", "tears", "sad", "sadness", "depressed", "lonely", "silhouette", "dark",
]);

/**
 * queries رو تمیز می‌کنه: حداکثر ۴ کلمه، حذفِ کلماتِ پرریسک و اعدادِ تکی (سال)،
 * و اگه چیزی نموند → یکی از CALM_BACKDROPS (چرخشی، تا پشت‌سرِ هم تکراری نشه).
 * خالص (بدونِ AI/شبکه) → قابلِ تست.
 */
export function sanitizeQueries(queries) {
  let backdropIdx = 0;
  return (queries || []).map((q) => {
    const words = String(q ?? "")
      .toLowerCase()
      .replace(/[^a-z\s-]/g, " ") // اعداد/علائم (مثلِ ۲۰۲۱) حذف
      .split(/\s+/)
      .filter((w) => w && !RISKY_QUERY_WORDS.has(w.replace(/-/g, "")));
    const kept = words.slice(0, 4).join(" ").trim();
    if (kept.split(/\s+/).filter(Boolean).length >= 2) return kept;
    const pick = CALM_BACKDROPS[backdropIdx % CALM_BACKDROPS.length];
    backdropIdx++;
    return pick;
  });
}
