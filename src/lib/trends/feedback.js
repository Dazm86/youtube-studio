// ۲۰۲۶-۱۲-۲۰ — حلقه‌ی بازخورد از ویدیوهایِ خودِ کانال (pure). موضوعی که شبیهِ
// ویدیوهایِ موفقِ قبلی (نگه‌داشتِ بالا) باشه تا ۵ امتیاز می‌گیره؛ ویدیوهایِ بی‌بازدید
// یا بی‌داده نادیده‌ان (getTopPerformingVideos خودش حداقلِ ۱۰ بازدید می‌خواد).
import { similarity } from "../utils/topicSimilarity.js";

export const OWN_BOOST_MAX = 5;

/**
 * @param {string} topic
 * @param {{title:string, retention_pct?:number|string}[]} topVideos  مرتب‌شده: بهترین اول
 * @returns {{boost:number, matchedTitle:string|null}}
 */
export function computeOwnPerformanceBoost(topic, topVideos, { max = OWN_BOOST_MAX, minSim = 0.4 } = {}) {
  let best = { boost: 0, matchedTitle: null };
  const n = (topVideos || []).length;
  (topVideos || []).forEach((v, idx) => {
    const sim = similarity(topic, v.title);
    if (sim < minSim) return;
    // بهترین ویدیو وزنِ کامل، پنجمی ≈ ۶۰٪
    const rankWeight = n <= 1 ? 1 : 1 - (idx / (n - 1)) * 0.4;
    const boost = Math.round(max * Math.min(1, sim) * rankWeight);
    if (boost > best.boost) best = { boost, matchedTitle: v.title };
  });
  return best;
}
