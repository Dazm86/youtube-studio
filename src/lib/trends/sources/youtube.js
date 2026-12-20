// Official YouTube Data API v3 (search.list + videos.list) — needs its own
// read-only API key rather than the channel's OAuth session, since the
// scheduled 6-hour scan runs with no browser session attached (same reason
// the scheduler and worker paths already avoid depending on a live
// session). Create a plain "API key" credential (not OAuth client) in the
// same Google Cloud project, restricted to YouTube Data API v3, and set it
// as YOUTUBE_API_KEY in Render.
//
// Used for two signals per candidate topic:
//   - competition: how many/how big the existing videos for this exact
//     keyword already are (more existing supply = harder for a new,
//     unknown channel to break in = LOWER score, on purpose — see
//     scoring.js)
//   - view growth: how fast recent videos on this topic are picking up
//     views relative to their age

import { outlierRatio, pickOutliers } from '../outliers.js';

const YT_BASE = 'https://www.googleapis.com/youtube/v3';

/**
 * Searches recent videos for a keyword and pulls view/publish stats for
 * them. Returns totalResults (competition volume proxy) and per-video
 * views-per-day (growth proxy).
 */
export async function searchRecentVideos(
  keyword,
  { publishedAfterDays = 60, maxResults = 15 } = {}
) {
  const apiKey = process.env.YOUTUBE_API_KEY;
  if (!apiKey) {
    console.warn('[trends:youtube] YOUTUBE_API_KEY not set — skipping YouTube signal for', keyword);
    return { items: [], totalResults: null, error: 'YOUTUBE_API_KEY not set' };
  }

  try {
    const publishedAfter = new Date(Date.now() - publishedAfterDays * 86400000).toISOString();
    const searchParams = new URLSearchParams({
      part: 'snippet',
      type: 'video',
      order: 'viewCount',
      maxResults: String(maxResults),
      publishedAfter,
      q: keyword,
      key: apiKey,
    });
    const searchRes = await fetch(`${YT_BASE}/search?${searchParams.toString()}`);
    if (!searchRes.ok) throw new Error(`search HTTP ${searchRes.status}`);
    const searchJson = await searchRes.json();
    const totalResults = searchJson.pageInfo?.totalResults ?? null;
    const videoIds = (searchJson.items || []).map((i) => i.id?.videoId).filter(Boolean);
    if (videoIds.length === 0) return { items: [], totalResults, error: null };

    const statsParams = new URLSearchParams({
      part: 'statistics,snippet',
      id: videoIds.join(','),
      key: apiKey,
    });
    const statsRes = await fetch(`${YT_BASE}/videos?${statsParams.toString()}`);
    if (!statsRes.ok) throw new Error(`videos HTTP ${statsRes.status}`);
    const statsJson = await statsRes.json();

    const items = (statsJson.items || []).map((v) => {
      const publishedAt = new Date(v.snippet.publishedAt).getTime();
      const ageDays = Math.max(1, (Date.now() - publishedAt) / 86400000);
      const views = Number(v.statistics?.viewCount || 0);
      return {
        videoId: v.id,
        title: v.snippet?.title,
        channelId: v.snippet?.channelId,
        channelTitle: v.snippet?.channelTitle,
        publishedAt: v.snippet.publishedAt,
        views,
        viewsPerDay: views / ageDays,
      };
    });
    // ۲۰۲۶-۱۲-۲۰ — اندازه‌ی کانالِ هر ویدیو (channels.list = ۱ واحد، بدونِ search)،
    // برایِ تشخیصِ outlier. شکستش هیچ‌چیز رو نمی‌شکنه (فقط subscribers=null می‌مونه).
    await attachChannelStats(items, apiKey);
    return { items, totalResults, error: null };
  } catch (err) {
    console.warn(`[trends:youtube] searchRecentVideos("${keyword}") failed:`, err.message);
    return { items: [], totalResults: null, error: String(err.message || err) };
  }
}

/**
 * subscribers و outlierRatio رو به آیتم‌ها اضافه می‌کنه (درجا). بیشترین ۵۰ کانال در
 * یک درخواست. subscriberِ مخفی → null.
 */
async function attachChannelStats(items, apiKey) {
  for (const it of items) {
    it.subscribers = null;
    it.outlierRatio = null;
  }
  try {
    const ids = [...new Set(items.map((i) => i.channelId).filter(Boolean))].slice(0, 50);
    if (ids.length === 0) return;
    const params = new URLSearchParams({ part: 'statistics', id: ids.join(','), key: apiKey });
    const res = await fetch(`${YT_BASE}/channels?${params.toString()}`);
    if (!res.ok) throw new Error(`channels HTTP ${res.status}`);
    const json = await res.json();
    const subsByChannel = new Map();
    for (const c of json.items || []) {
      const st = c.statistics || {};
      subsByChannel.set(c.id, st.hiddenSubscriberCount ? null : Number(st.subscriberCount ?? NaN));
    }
    for (const it of items) {
      const subs = subsByChannel.get(it.channelId);
      if (subs != null && Number.isFinite(subs)) {
        it.subscribers = subs;
        it.outlierRatio = outlierRatio(it.views, subs);
      }
    }
  } catch (err) {
    console.warn('[trends:youtube] channel stats failed (outlier info skipped):', err.message);
  }
}

/**
 * ۲۰۲۶-۱۲-۲۰ — پیدا کردنِ ویدیوهایِ outlier تو یک نیش (Nexlev-مانند، رایگان):
 * ویدیوهایِ ۹۰ روزِ اخیرِ پربازدید برایِ یک کلیدواژه، فقط از کانال‌هایِ کوچک
 * (≤۱۰۰k سابسکرایبر) که بازدیدشون ≥ ۵ برابرِ اندازه‌ی کانال‌شونه.
 * هزینه: ۱۰۲ واحدِ سهمیه (یک search.list + videos.list + channels.list).
 */
export async function fetchOutlierVideos(keyword, { publishedAfterDays = 90, maxResults = 25, limit = 4 } = {}) {
  const apiKey = process.env.YOUTUBE_API_KEY;
  if (!apiKey) return [];
  try {
    const publishedAfter = new Date(Date.now() - publishedAfterDays * 86400000).toISOString();
    const searchParams = new URLSearchParams({
      part: 'snippet',
      type: 'video',
      order: 'viewCount',
      maxResults: String(maxResults),
      publishedAfter,
      relevanceLanguage: 'en',
      q: keyword,
      key: apiKey,
    });
    const searchRes = await fetch(`${YT_BASE}/search?${searchParams.toString()}`);
    if (!searchRes.ok) throw new Error(`search HTTP ${searchRes.status}`);
    const searchJson = await searchRes.json();
    const ids = (searchJson.items || []).map((i) => i.id?.videoId).filter(Boolean);
    if (ids.length === 0) return [];
    const statsParams = new URLSearchParams({ part: 'statistics,snippet', id: ids.join(','), key: apiKey });
    const statsRes = await fetch(`${YT_BASE}/videos?${statsParams.toString()}`);
    if (!statsRes.ok) throw new Error(`videos HTTP ${statsRes.status}`);
    const statsJson = await statsRes.json();
    const items = (statsJson.items || []).map((v) => ({
      videoId: v.id,
      title: v.snippet?.title,
      channelId: v.snippet?.channelId,
      channelTitle: v.snippet?.channelTitle,
      publishedAt: v.snippet?.publishedAt,
      views: Number(v.statistics?.viewCount || 0),
    }));
    await attachChannelStats(items, apiKey);
    return pickOutliers(items, { limit });
  } catch (err) {
    console.warn(`[trends:youtube] fetchOutlierVideos("${keyword}") failed:`, err.message);
    return [];
  }
}
