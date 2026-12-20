// ۲۰۲۶-۱۲-۲۰ — انتخابِ موضوع‌هایِ هر اسکن (pure، بدونِ DB/شبکه).
//
// مشکلِ قبلی: فقط موضوع‌هایی با امتیاز ≥ TREND_MIN_SCORE (۷۵) ذخیره می‌شدن، و
// حذفِ تکراری‌ها *بعد* از این فیلتر انجام می‌شد. وقتی Google Trends/یوتیوب جواب
// نمی‌دادن، امتیازِ همه‌ی کاندیدها «خنثی» می‌شد (سقفِ ≈۵۷) و اسکن کلاً خالی
// برمی‌گشت. حالا:
//   ۱) اول تکراری‌ها حذف می‌شن، بعد آستانه اعمال می‌شه (جایگزین‌ها از میانِ
//      موضوع‌هایِ تازه می‌آن، نه این‌که موضوعِ خوبِ تکراری جا رو خالی بذاره)
//   ۲) آستانه پلکانیه: ۷۵ → ۶۵ → ۵۵ → ۴۵ تا حداقلِ `minTopics` موضوع پیدا بشه
//   ۳) اگه حتی ته پله هم چیزی نبود، بهترینِ باقی‌مانده (بدونِ آستانه) برداشته می‌شه
//   هر موضوع برچسبِ selectionTier می‌گیره: normal | relaxed | fallback
//   (evergreen رو evergreen.js اضافه می‌کنه). آستانه‌ی عادی دست‌نخورده می‌مونه:
//   اگه موضوعِ واجدِ شرایط هست، رفتار دقیقاً مثلِ قبله.
import { filterNewTopics } from "./dedupe.js";

export function buildThresholdLadder(minScore, relaxStep, floorScore) {
  const ladder = [];
  const step = relaxStep > 0 ? relaxStep : 10;
  for (let t = minScore; t >= floorScore; t -= step) ladder.push(t);
  if (ladder.length === 0) ladder.push(minScore);
  return ladder;
}

/**
 * @param {object} p
 * @param {Array}  p.scored          کاندیدها با scoreTotal، مرتب‌شده‌ی نزولی
 * @param {string[]} p.existingTexts موضوع/عنوان‌هایِ موجود (برایِ حذفِ تکراری)
 * @param {number} p.minScore        آستانه‌ی عادی (TREND_MIN_SCORE)
 * @param {number} p.topN            سقفِ تعدادِ موضوع در حالتِ عادی
 * @param {number} [p.minTopics=1]   حداقلِ موضوع در هر اسکن (TREND_MIN_TOPICS)
 * @param {number} [p.relaxStep=10]
 * @param {number} [p.floorScore=45] کفِ آستانه‌ی پلکانی
 * @param {number} [p.relaxedMax=5]  سقفِ تعدادِ موضوع در حالتِ relaxed/fallback
 * @returns {{topics:Array, tier:string, thresholdUsed:number|null, ladder:number[], skipped:Array}}
 */
export function selectTopics({
  scored,
  existingTexts,
  minScore,
  topN,
  minTopics = 1,
  relaxStep = 10,
  floorScore = 45,
  relaxedMax = 5,
}) {
  const sorted = [...(scored || [])].sort((a, b) => (b.scoreTotal || 0) - (a.scoreTotal || 0));
  const { kept, skipped } = filterNewTopics(sorted, existingTexts);
  const ladder = buildThresholdLadder(minScore, relaxStep, Math.min(floorScore, minScore));
  const need = Math.max(0, minTopics);

  const tag = (list, tier, thresholdUsed) =>
    list.map((t) => ({ ...t, selectionTier: tier, thresholdUsed }));

  // پله‌ی عادی: دقیقاً رفتارِ قبلی (همه‌ی واجدین تا TOP_N)
  const normal = kept.filter((t) => (t.scoreTotal || 0) >= minScore).slice(0, topN);
  if (normal.length >= Math.max(need, 1)) {
    return { topics: tag(normal, "normal", minScore), tier: "normal", thresholdUsed: minScore, ladder, skipped };
  }
  // minTopics=0 یعنی «ضمانت نمی‌خوام» → رفتارِ قبلی (فقط واجدین، هر چند تا)
  if (need === 0) {
    return { topics: [], tier: "none", thresholdUsed: null, ladder, skipped };
  }

  // پله‌هایِ آسان‌تر
  for (const t of ladder.slice(1)) {
    const list = kept.filter((x) => (x.scoreTotal || 0) >= t).slice(0, Math.max(need, relaxedMax));
    if (list.length >= need) {
      return { topics: tag(list, "relaxed", t), tier: "relaxed", thresholdUsed: t, ladder, skipped };
    }
  }

  // ته‌پله: بهترین‌هایِ باقی‌مانده بدونِ آستانه
  if (need > 0 && kept.length > 0) {
    return {
      topics: tag(kept.slice(0, need), "fallback", null),
      tier: "fallback",
      thresholdUsed: null,
      ladder,
      skipped,
    };
  }

  return { topics: [], tier: "none", thresholdUsed: null, ladder, skipped };
}
