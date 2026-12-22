// Orchestrates the full Trend Finder pipeline:
//   Google Trends -> YouTube -> TikTok/Reddit -> News -> AI Analyzer
//   -> scoring -> top N above threshold -> saved as 'pending' for
//   human approval in the /trends UI.
//
// Mirrors this codebase's existing resilience philosophy: every source
// call already degrades gracefully on its own (see sources/*.js), and a
// failure in one candidate's deep-signal fetch or AI batch never aborts
// the whole scan — worst case that candidate gets neutral/heuristic
// scores instead of measured ones.

import { collectInitialCandidates, enrichCandidatesWithDeepSignals } from './candidates.js';
import { analyzeTopics } from './analyzer.js';
import { ensureTrendsSchema, createScanRow, finishScanRow, saveTrendTopics, listTopicsForDedupe } from './db.js';
import { getAllVideos, getTopPerformingVideos } from '../db/index.js';
import { logEvent } from '../activityLog.js';
import { getSeedKeywords } from './seeds.js';
import { selectTopics } from './selection.js';
import { assessSourceHealth } from './health.js';
import { generateEvergreenTopics } from './evergreen.js';
import { computeOwnPerformanceBoost } from './feedback.js';

const MIN_SCORE = Number(process.env.TREND_MIN_SCORE || 75);
const TOP_N = Number(process.env.TREND_TOP_N || 20);
// ۲۰۲۶-۱۲-۲۰ — ضمانتِ حداقلِ خروجی: هر اسکن حداقل این‌قدر موضوع می‌ده (۰ = رفتارِ قدیمی).
// اگه موضوعِ واجدِ آستانه‌ی ۷۵ نبود: آستانه پله‌پله کم می‌شه، بعد بهترینِ باقی‌مانده،
// و اگه کاندیدی نبود موضوعِ evergreen ساخته می‌شه.
const MIN_TOPICS = Math.max(0, Number(process.env.TREND_MIN_TOPICS ?? 1));
const RELAX_STEP = Number(process.env.TREND_RELAX_STEP || 10);
const FLOOR_SCORE = Number(process.env.TREND_FLOOR_SCORE || 45);
const RELAXED_MAX = Number(process.env.TREND_RELAXED_MAX || 5);
// اگه بهترینِ انتخاب‌شده زیرِ این امتیاز بود، موضوعِ evergreen به‌جایش می‌آد
const EVERGREEN_BELOW = Number(process.env.TREND_EVERGREEN_BELOW || 40);

function computeTotal(t) {
  return (
    (t.scoreSearchGrowth || 0) +
    (t.scoreViewGrowth || 0) +
    (t.scoreFreshness || 0) +
    (t.scoreCompetition || 0) +
    (t.scoreShortsFit || 0) +
    (t.scoreLongFit || 0)
  );
}

/**
 * Runs one full trend scan end-to-end.
 * @param {object} opts
 * @param {(event: object) => void} opts.emit - progress callback, called
 *   with small JSON-serializable events; API routes forward these as
 *   NDJSON lines so the UI can show live stage-by-stage progress.
 */
export async function runTrendScan({ emit = () => {} } = {}) {
  await ensureTrendsSchema();
  const scanId = await createScanRow();
  emit({ stage: 'start', scanId });

  try {
    const initialCandidates = await collectInitialCandidates({ emit });
    emit({ stage: 'candidates_collected', count: initialCandidates.length });

    const enriched = await enrichCandidatesWithDeepSignals(initialCandidates, { emit });

    // ۲۰۲۶-۱۲-۲۰ — بازخوردِ ویدیوهایِ خودِ کانال (بهترین نگه‌داشت). هر شکستی = بدونِ بازخورد.
    let topVideos = [];
    try {
      topVideos = (await getTopPerformingVideos(5)) || [];
    } catch (fbErr) {
      console.warn('trend scan: خواندنِ ویدیوهایِ موفقِ قبلی شکست خورد (بدونِ بازخورد ادامه می‌دیم):', fbErr.message);
    }

    const analyzed = await analyzeTopics(enriched, { emit, topVideos });

    const scored = analyzed
      .map((t) => {
        const own = computeOwnPerformanceBoost(t.finalTopic || t.topic, topVideos);
        return {
          ...t,
          ownBoost: own.boost,
          ownBoostMatched: own.matchedTitle,
          scoreTotal: Math.min(100, computeTotal(t) + own.boost),
        };
      })
      .sort((a, b) => b.scoreTotal - a.scoreTotal);

    // سلامتِ منابع: Trends/یوتیوب/AI خراب = امتیازهایِ خنثی؛ بی‌صدا نمونه
    const health = assessSourceHealth(analyzed, {
      hasYoutubeKey: Boolean(process.env.YOUTUBE_API_KEY),
      seedCount: initialCandidates.seedCount ?? 0,
      trendsRelatedCount: initialCandidates.trendsRelatedCount ?? 0,
      youtubeError: analyzed.find((c) => c.youtubeError && c.youtubeError !== 'YOUTUBE_API_KEY not set')?.youtubeError || null,
      minScore: MIN_SCORE,
    });
    for (const message of new Set([initialCandidates.apifyNote, enriched.apifyNote].filter(Boolean))) {
      health.warnings.push({ source: 'apify', level: 'warn', message });
    }
    if (health.warnings.length > 0) {
      emit({ stage: 'warnings', warnings: health.warnings });
      for (const w of health.warnings) console.warn(`trend scan ⚠️ [${w.source}] ${w.message}`);
    }

    // ۲۰۲۶-۱۰-۰۱ — حذفِ موضوع‌هایِ تکراری قبل از slice(TOP_N) (تا جایِ
    // خالی با موضوعِ تازه پر بشه): موضوعِ ساخته‌شده/تو صف/شبیهِ عنوانِ
    // ویدیوهایِ قبلی دوباره پیشنهاد نمی‌شه. هر شکستی تو این چک (DB و...)
    // یعنی «بدونِ فیلتر ادامه بده» — نباید اسکن رو بگیره.
    let existingTexts = [];
    try {
      const [topicRows, videos] = await Promise.all([listTopicsForDedupe(), getAllVideos()]);
      existingTexts = [...topicRows.map((r) => r.topic), ...videos.map((v) => v.title)];
    } catch (dedupeErr) {
      console.error('trend dedupe lookup failed (continuing without it):', dedupeErr.message);
    }
    // ۲۰۲۶-۱۲-۲۰ — انتخاب: اول حذفِ تکراری، بعد آستانه‌ی پلکانی (selection.js)
    const selection = selectTopics({
      scored,
      existingTexts,
      minScore: MIN_SCORE,
      topN: TOP_N,
      minTopics: MIN_TOPICS,
      relaxStep: RELAX_STEP,
      floorScore: FLOOR_SCORE,
      relaxedMax: RELAXED_MAX,
    });
    if (selection.skipped.length > 0) {
      console.log(`trend scan: ${selection.skipped.length} موضوعِ تکراری حذف شد:`, selection.skipped.map((s) => `«${s.topic}» ≈ «${s.matched}»`).join(' | '));
    }
    let qualifying = selection.topics;
    let tier = selection.tier;

    // آخرین شبکه‌ی ایمنی: هیچ کاندیدی نبود، یا بهترینش خیلی ضعیفه → evergreen
    const best = qualifying.length ? Math.max(...qualifying.map((t) => t.scoreTotal || 0)) : -1;
    const needEvergreen =
      MIN_TOPICS > 0 &&
      process.env.TREND_EVERGREEN !== 'false' &&
      (tier === 'none' || (tier === 'fallback' && best < EVERGREEN_BELOW));
    if (needEvergreen) {
      try {
        const evergreen = await generateEvergreenTopics({
          seeds: getSeedKeywords(),
          existingTexts,
          n: Math.min(3, Math.max(1, MIN_TOPICS)),
        });
        if (evergreen.length > 0) {
          qualifying = evergreen;
          tier = 'evergreen';
        }
      } catch (egErr) {
        console.warn('trend scan: ساختِ موضوعِ evergreen شکست خورد:', egErr.message);
      }
    }
    if (tier !== 'normal') {
      console.log(`trend scan: سطحِ انتخاب = ${tier} (آستانه‌ی استفاده‌شده: ${selection.thresholdUsed ?? '—'}، ${qualifying.length} موضوع)`);
    }

    const notes = {
      tier,
      thresholdUsed: selection.thresholdUsed,
      minScore: MIN_SCORE,
      minTopics: MIN_TOPICS,
      warnings: health.warnings,
      degraded: health.degraded,
    };

    await saveTrendTopics(scanId, qualifying);
    await finishScanRow(scanId, {
      status: 'completed',
      topicsFound: qualifying.length,
      candidatesConsidered: scored.length,
      notes,
    });

    logEvent({
      type: 'trend_scan_completed',
      message:
        `اسکنِ ترند انجام شد — از ${scored.length} کاندید، ${qualifying.length} موضوع ${
          tier === 'normal' ? 'واجدِ شرایط' : `(سطحِ ${tier}، زیرِ آستانه‌ی عادی)`
        } پیدا شد` + (health.warnings.length ? ` ⚠️ ${health.warnings.map((w) => w.source).join('، ')} مشکل داشت` : ''),
      metadata: { scanId, candidatesConsidered: scored.length, topicsFound: qualifying.length, tier, warnings: health.warnings },
    });

    emit({
      stage: 'done',
      scanId,
      candidatesConsidered: scored.length,
      topicsFound: qualifying.length,
      minScore: MIN_SCORE,
      tier,
      warnings: health.warnings,
    });

    return { scanId, candidatesConsidered: scored.length, topics: qualifying };
  } catch (err) {
    const message = String(err?.message || err);
    await finishScanRow(scanId, { status: 'failed', error: message }).catch(() => {});
    logEvent({ type: 'trend_scan_failed', message: `اسکنِ ترند شکست خورد: ${message}`, metadata: { scanId, error: message } });
    emit({ stage: 'error', message });
    throw err;
  }
}
