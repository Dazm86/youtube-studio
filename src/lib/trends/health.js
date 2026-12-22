// ۲۰۲۶-۱۲-۲۰ — سلامتِ منابعِ یک اسکن (pure). وقتی Google Trends یا یوتیوب جواب
// نمی‌دن، امتیازِ کاندیدها «خنثی» می‌شه و اسکن بی‌صدا خالی یا بی‌کیفیت برمی‌گرده؛
// این تابع اون وضعیت رو به هشدارِ قابلِ‌فهم تبدیل می‌کنه (لاگ + UI).
//
// سقفِ امتیازِ وقتی هر دو منبعِ اصلی خرابه: خنثی‌ها (searchGrowth ۱۲ + viewGrowth ۱۰ +
// freshness ۷ + competition ۸ = ۳۷) + حداکثرِ قضاوتِ AI (۲۰) = ۵۷. این عدد
// تو scoring.js تعریف شده؛ اگه عوض شد، این‌جا هم عوض کن.
export const NEUTRAL_SCORE_CEILING = 12 + 10 + 7 + 8 + 10 + 10;

const BAD_SHARE = 0.6;

function share(list, pred) {
  if (!list.length) return 0;
  return list.filter(pred).length / list.length;
}

/**
 * @param {Array} enriched  کاندیدهایِ بعد از enrichCandidatesWithDeepSignals/analyze
 * @param {object} p
 * @param {boolean} p.hasYoutubeKey
 * @param {number} p.seedCount
 * @param {number} p.trendsRelatedCount  چند کاندید از Google Trends اومد
 * @param {string|null} [p.youtubeError] آخرین خطای یوتیوب (مثلاً "HTTP 403")
 * @param {number} p.minScore
 */
export function assessSourceHealth(enriched, { hasYoutubeKey, seedCount = 0, trendsRelatedCount = 0, youtubeError = null, minScore = 75 }) {
  const list = enriched || [];
  const warnings = [];

  const trendsEmptyShare = share(list, (c) => !c.interestSeries || c.interestSeries.length < 6);
  const trendsDegraded = list.length > 0 && trendsEmptyShare >= BAD_SHARE;
  const trendsSeedsDead = seedCount > 0 && trendsRelatedCount === 0;
  if (trendsDegraded || trendsSeedsDead) {
    warnings.push({
      source: "google_trends",
      level: "warn",
      message:
        "Google Trends جواب نداد (معمولاً محدودیتِ IPِ سرور): امتیازِ «رشدِ جست‌وجو» و «تازگی» برایِ بیشترِ کاندیدها خنثی شد.",
    });
  }

  let youtubeDegraded = false;
  if (!hasYoutubeKey) {
    youtubeDegraded = true;
    warnings.push({
      source: "youtube",
      level: "warn",
      message: "YOUTUBE_API_KEY تنظیم نشده: امتیازِ «رشدِ بازدید» و «رقابت» خنثی شد.",
    });
  } else {
    const ytNullShare = share(list, (c) => c.youtubeTotalResults === null || c.youtubeTotalResults === undefined);
    if (list.length > 0 && ytNullShare >= BAD_SHARE) {
      youtubeDegraded = true;
      const quota = /403|quota/i.test(String(youtubeError || ""));
      warnings.push({
        source: "youtube",
        level: "warn",
        message: quota
          ? "یوتیوب خطای 403 داد — احتمالاً سهمیه‌ی روزانه‌ی جستجویِ YouTube Data API (search.list: ۱۰۰ درخواست در روز) تموم شده. امتیازِ «رشدِ بازدید» و «رقابت» خنثی شد."
          : `یوتیوب برایِ بیشترِ کاندیدها جواب نداد${youtubeError ? ` (${youtubeError})` : ""}: امتیازِ «رشدِ بازدید» و «رقابت» خنثی شد.`,
      });
    }
  }

  const aiShare = share(list, (c) => c.aiFallback === true);
  const aiDegraded = list.length > 0 && aiShare >= 0.5;
  if (aiDegraded) {
    warnings.push({
      source: "ai",
      level: "warn",
      message: "تحلیل‌گرِ AI جواب نداد: امتیازِ «قابلیتِ شورت/لانگ» با حدسِ ساده پر شد و زاویه‌ها/عنوان‌ها خالیه.",
    });
  }

  if (trendsDegraded && youtubeDegraded && NEUTRAL_SCORE_CEILING < minScore) {
    warnings.push({
      source: "scoring",
      level: "error",
      message: `هر دو منبعِ اصلی خرابن، پس سقفِ امتیاز ≈${NEUTRAL_SCORE_CEILING} می‌شه و هیچ موضوعی از آستانه‌ی ${minScore} رد نمی‌شه — انتخاب از پله‌هایِ آسان‌تر/fallback انجام شد و باید دستی بررسی بشه.`,
    });
  }

  return {
    warnings,
    degraded: { trends: trendsDegraded || trendsSeedsDead, youtube: youtubeDegraded, ai: aiDegraded },
  };
}
