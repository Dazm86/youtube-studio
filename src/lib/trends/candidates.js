import { fetchRelatedQueries, fetchInterestOverTime } from './sources/googleTrends.js';
import { fetchNicheHotPosts } from './sources/reddit.js';
import { fetchNewsForKeyword } from './sources/news.js';
import { fetchTikTokSignal } from './sources/tiktok.js';
import { searchRecentVideos, fetchOutlierVideos } from './sources/youtube.js';
import { fetchAutocomplete } from './sources/autocomplete.js';
import { cleanVideoTitle } from './outliers.js';
import { getSeedKeywords } from './seeds.js';
import { scoreSearchGrowth, scoreViewGrowth, scoreFreshness, scoreCompetition } from './scoring.js';
import { mapWithConcurrency } from './utils.js';
import { apifyConfig, apifyTrends, normalizeTerm } from './sources/apifyTrends.js';

// import تنبل: db.js به pg وابسته‌ست و تست‌هایِ این فایل باید بدونِ node_modules اجرا بشن
const loadApifyStore = async () => (await import('./db.js')).apifyStore;

const MAX_CANDIDATES = Number(process.env.TREND_MAX_CANDIDATES || 25);
// Every external source already degrades to an empty/neutral result on its
// own failure (see sources/*.js), so running several in flight at once is
// safe — a slow/broken one just delays its own slot, not the whole batch.
const CONCURRENCY = Number(process.env.TREND_FETCH_CONCURRENCY || 4);

function normalize(str) {
  return (str || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cheapRankValue(entry) {
  // Rough pre-filter score used only to decide which candidates are worth
  // the expensive per-topic calls (Trends interest-over-time + YouTube),
  // NOT the real rubric score. Combines whatever raw signals we already
  // have for free from the collection stage.
  let v = 0;
  for (const t of entry.signals.trendsRelated || []) v += Number(t.value) || 1;
  for (const r of entry.signals.reddit || []) v += (r.score || 0) / 20 + (r.numComments || 0) / 10;
  v += (entry.signals.news?.length || 0) * 5;
  // ۲۰۲۶-۱۲-۲۰: autocomplete (تقاضایِ واقعیِ long-tail) و outlier (ویدیوی کوچک-کانال با
  // بازدیدِ چندبرابر). outlier عمداً وزنِ بالا داره تا از سقفِ MAX_CANDIDATES جا نمونه.
  for (const a of entry.signals.autocomplete || []) v += Math.max(1, 8 - (a.position || 0));
  for (const o of entry.signals.outliers || []) v += Math.min(o.outlierRatio || 0, 50) * 3;
  return v;
}

/**
 * Stage 1 (Google Trends + TikTok/Reddit + News in the user-facing
 * progress feed): builds a niche-scoped candidate pool from related/rising
 * Trends queries per seed, niche subreddit hot posts, and per-seed news
 * headlines, dedupes them, cheaply ranks, and caps to MAX_CANDIDATES
 * before anything expensive runs. Seed-level calls run CONCURRENCY at a
 * time rather than one after another.
 */
export async function collectInitialCandidates({ emit = () => {} } = {}) {
  const seeds = getSeedKeywords();
  const candidateMap = new Map();

  emit({ stage: 'google_trends', status: 'running', progress: `0/${seeds.length} seeds` });
  const trendsResults = await mapWithConcurrency(seeds, CONCURRENCY, async (seed, i) => {
    const result = await fetchRelatedQueries(seed);
    emit({ stage: 'google_trends', status: 'running', progress: `${i + 1}/${seeds.length} seeds` });
    return result;
  });
  // ۲۰۲۶-۱۲-۲۲ — مسیرِ مستقیم برایِ *همه‌ی* seedها خالی برگشت → Apify (کشِ ۷ روزه)
  let apifyNote = null;
  const apify = apifyConfig();
  if (apify.enabled && trendsResults.every((r) => r.rising.length === 0 && r.top.length === 0)) {
    const res = await apifyTrends(seeds, {
      kind: 'related',
      config: apify,
      store: await loadApifyStore(),
      onPoll: (sec) => emit({ stage: 'google_trends', status: 'running', progress: `Apify ${sec}s` }),
    });
    apifyNote = res.note;
    seeds.forEach((seed, i) => {
      const data = res.results.get(normalizeTerm(seed));
      if (data) trendsResults[i] = { rising: data.rising, top: data.top };
    });
    console.log(`trend scan: Apify (seed): ${res.fetched} تازه، ${res.cached} از کش`);
  }
  seeds.forEach((seed, i) => {
    const { rising, top } = trendsResults[i];
    for (const r of [...rising, ...top.slice(0, 5)]) {
      const key = normalize(r.query);
      if (!key) continue;
      const entry = candidateMap.get(key) || { topic: r.query, seed, signals: {} };
      entry.signals.trendsRelated = entry.signals.trendsRelated || [];
      entry.signals.trendsRelated.push({ value: r.value, fromSeed: seed });
      candidateMap.set(key, entry);
    }
  });
  emit({ stage: 'google_trends', status: 'done', count: candidateMap.size });

  emit({ stage: 'tiktok_reddit', status: 'running' });
  const redditPosts = await fetchNicheHotPosts();
  for (const p of redditPosts) {
    const key = normalize(p.title);
    if (!key) continue;
    const entry = candidateMap.get(key) || { topic: p.title, signals: {} };
    entry.signals.reddit = entry.signals.reddit || [];
    entry.signals.reddit.push(p);
    candidateMap.set(key, entry);
  }
  // TikTok: deliberate no-op stub today (see sources/tiktok.js) — called
  // here so it's automatically picked up the day a real adapter exists.
  await fetchTikTokSignal(null);
  emit({ stage: 'tiktok_reddit', status: 'done', count: redditPosts.length });

  emit({ stage: 'news', status: 'running', progress: `0/${seeds.length} seeds` });
  const newsResults = await mapWithConcurrency(seeds, CONCURRENCY, async (seed, i) => {
    const items = await fetchNewsForKeyword(seed);
    emit({ stage: 'news', status: 'running', progress: `${i + 1}/${seeds.length} seeds` });
    return items;
  });
  seeds.forEach((seed, i) => {
    for (const n of newsResults[i].slice(0, 5)) {
      const key = normalize(n.title);
      if (!key) continue;
      const entry = candidateMap.get(key) || { topic: n.title, seed, signals: {} };
      entry.signals.news = entry.signals.news || [];
      entry.signals.news.push(n);
      candidateMap.set(key, entry);
    }
  });
  emit({ stage: 'news', status: 'done', count: candidateMap.size });

  // ۲۰۲۶-۱۲-۲۰ — autocomplete: بدونِ سهمیه و مستقل از Google Trends
  if (process.env.TREND_AUTOCOMPLETE !== 'false') {
    emit({ stage: 'autocomplete', status: 'running', progress: `0/${seeds.length} seeds` });
    const acResults = await mapWithConcurrency(seeds, CONCURRENCY, async (seed, i) => {
      const items = await fetchAutocomplete(seed);
      emit({ stage: 'autocomplete', status: 'running', progress: `${i + 1}/${seeds.length} seeds` });
      return items;
    });
    seeds.forEach((seed, i) => {
      acResults[i].forEach((text, position) => {
        const key = normalize(text);
        if (!key) return;
        const entry = candidateMap.get(key) || { topic: text, seed, signals: {} };
        entry.signals.autocomplete = entry.signals.autocomplete || [];
        entry.signals.autocomplete.push({ fromSeed: seed, position });
        candidateMap.set(key, entry);
      });
    });
    emit({ stage: 'autocomplete', status: 'done', count: candidateMap.size });
  }

  // ۲۰۲۶-۱۲-۲۰ — outlierها: فقط چند seed در هر اسکن (هر کدوم ≈۱۰۲ واحدِ سهمیه‌ی
  // یوتیوب)، با چرخشِ روزانه تا طی چند روز همه‌ی seedها نوبت بگیرن.
  // TREND_OUTLIER_SEEDS=0 خاموشش می‌کنه.
  const outlierSeedCount = Math.max(0, Number(process.env.TREND_OUTLIER_SEEDS ?? 2));
  if (outlierSeedCount > 0 && process.env.YOUTUBE_API_KEY && seeds.length > 0) {
    emit({ stage: 'outliers', status: 'running' });
    const picked = pickRotatingSeeds(seeds, outlierSeedCount);
    const outlierResults = await mapWithConcurrency(picked, 2, (seed) => fetchOutlierVideos(seed));
    let added = 0;
    picked.forEach((seed, i) => {
      for (const o of outlierResults[i]) {
        const topic = cleanVideoTitle(o.title);
        const key = normalize(topic);
        if (!key || topic.split(' ').length < 3) continue;
        const entry = candidateMap.get(key) || { topic, seed, signals: {} };
        entry.signals.outliers = entry.signals.outliers || [];
        entry.signals.outliers.push({
          videoId: o.videoId,
          channelTitle: o.channelTitle,
          views: o.views,
          subscribers: o.subscribers,
          outlierRatio: Math.round(o.outlierRatio * 10) / 10,
        });
        candidateMap.set(key, entry);
        added++;
      }
    });
    emit({ stage: 'outliers', status: 'done', count: added });
  }

  const ranked = Array.from(candidateMap.values()).sort((a, b) => cheapRankValue(b) - cheapRankValue(a));
  const top = ranked.slice(0, MAX_CANDIDATES);
  // ۲۰۲۶-۱۲-۲۰: برایِ هشدارِ سلامتِ منابع (health.js) — چند کاندید از خودِ Google Trends اومد
  top.trendsRelatedCount = ranked.filter((e) => (e.signals.trendsRelated || []).length > 0).length;
  top.seedCount = seeds.length;
  top.apifyNote = apifyNote;
  return top;
}

/** n seed با چرخشِ روزانه (بدونِ تکرار) */
export function pickRotatingSeeds(seeds, n, rotation = Math.floor(Date.now() / 86400000)) {
  const len = seeds.length;
  const count = Math.min(n, len);
  const out = [];
  for (let k = 0; k < count; k++) out.push(seeds[(rotation * count + k) % len]);
  return [...new Set(out)];
}

/**
 * Stage 2: for each surviving candidate, fetches the expensive per-topic
 * signals (Trends interest-over-time, YouTube competition/view-velocity)
 * and computes the 4 deterministic rubric scores from scoring.js.
 * Candidates are processed CONCURRENCY at a time.
 */
export async function enrichCandidatesWithDeepSignals(candidates, { emit = () => {} } = {}) {
  let completed = 0;
  const enriched = await mapWithConcurrency(candidates, CONCURRENCY, async (c) => {
    const [interestSeries, youtubeResult] = await Promise.all([
      fetchInterestOverTime(c.topic),
      searchRecentVideos(c.topic),
    ]);
    completed++;
    emit({ stage: 'google_trends', status: 'running', progress: `signals ${completed}/${candidates.length}` });
    emit({ stage: 'youtube', status: 'running', progress: `${completed}/${candidates.length}` });

    return {
      ...c,
      interestSeries,
      youtubeItems: youtubeResult.items,
      youtubeTotalResults: youtubeResult.totalResults,
      youtubeError: youtubeResult.error || null,
      scoreSearchGrowth: scoreSearchGrowth(interestSeries),
      scoreViewGrowth: scoreViewGrowth(youtubeResult.items),
      scoreFreshness: scoreFreshness(interestSeries),
      scoreCompetition: scoreCompetition(youtubeResult.totalResults),
    };
  });
  emit({ stage: 'youtube', status: 'done', count: enriched.length });

  // ۲۰۲۶-۱۲-۲۲ — کاندیدهایی که روندِ مستقیم نگرفتن (به ترتیبِ رتبه) → Apify.
  // اول کش؛ برایِ تازه‌ها سقفِ روزانه (۱۰) اعمال می‌شه.
  const apify = apifyConfig();
  const missing = enriched.filter((c) => !c.interestSeries || c.interestSeries.length < 6);
  if (apify.enabled && missing.length > 0) {
    const res = await apifyTrends(missing.map((c) => c.topic), {
      kind: 'interest',
      config: apify,
      store: await loadApifyStore(),
      onPoll: (sec) => emit({ stage: 'google_trends', status: 'running', progress: `Apify ${sec}s` }),
    });
    for (const c of missing) {
      const series = res.results.get(normalizeTerm(c.topic))?.series;
      if (!series || series.length < 6) continue;
      c.interestSeries = series;
      c.scoreSearchGrowth = scoreSearchGrowth(series);
      c.scoreFreshness = scoreFreshness(series);
    }
    enriched.apifyNote = res.note;
    console.log(`trend scan: Apify (روند): ${res.fetched} تازه، ${res.cached} از کش`);
  }
  emit({ stage: 'google_trends', status: 'done' });
  return enriched;
}
