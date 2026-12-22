// src/lib/trends/sources/apifyTrends.js — Google Trends از طریقِ Apify (فقط fallback)
//
// ۲۰۲۶-۱۲-۲۲ — مسیرِ مستقیم و رایگانِ Google Trends رویِ IPِ Render معمولاً مسدوده.
// این ماژول actorِ `apify/google-trends-scraper` رو صدا می‌زنه، ولی چون پولیه
// (اعتبارِ رایگان: ۵ دلار در ماه، قیمت «از ۳ دلار برای ۱۰۰۰ نتیجه»):
//   - فقط وقتی مسیرِ مستقیم شکست بخوره (تصمیم تو candidates.js)
//   - همه‌ی عبارت‌ها تو یک run
//   - کش: روندِ علاقه ۷۲ ساعت، کوئری‌هایِ مرتبطِ seed یک هفته
//   - سقف: ۱۰ عبارتِ «روند» در روز، ۱۲۰۰ عبارت در ماه (تقویمی؛ چرخه‌ی صورتحسابِ
//     Apify از تاریخِ ساختِ حسابه، پس حاشیه رو نگه دار)
// وابستگی ندارد (fetch و store تزریق می‌شن) → تست با nodeِ خالی.
// توکن هیچ‌وقت لاگ نمی‌شه و فقط تو هدر Authorization می‌ره.

const API = "https://api.apify.com/v2";
const DONE = new Set(["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"]);

export function apifyConfig(env = process.env) {
  const num = (v, d) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  const token = String(env.APIFY_TOKEN || "").trim();
  return {
    enabled: token.length > 0,
    token,
    actor: String(env.APIFY_TRENDS_ACTOR || "apify/google-trends-scraper").trim(),
    geo: String(env.APIFY_TRENDS_GEO || "US").trim(),
    monthlyCap: num(env.APIFY_TRENDS_MONTHLY_CAP, 1200),
    dailyInterestCap: num(env.APIFY_TRENDS_DAILY_CAP, 10),
    ttlHours: { interest: 72, related: 168 },
  };
}

export function normalizeTerm(term) {
  return String(term || "").toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}

/** آیتم‌هایِ datasetِ actor → Map(term → {series, rising, top}) با همون شکلِ googleTrends.js */
export function parseApifyItems(items) {
  const out = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    const term = normalizeTerm(it?.searchTerm ?? it?.inputUrlOrTerm);
    if (!term) continue;
    const series = (it.interestOverTime_timelineData || [])
      .filter((p) => p?.hasData?.[0] !== false)
      .map((p) => ({ time: Number(p.time) * 1000, value: Number(p.value?.[0] ?? 0) }))
      .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value));
    const queries = (list) =>
      (Array.isArray(list) ? list : []).filter((q) => q?.query).map((q) => ({ query: q.query, value: Number(q.value) || 1 }));
    out.set(term, { series, rising: queries(it.relatedQueries_rising), top: queries(it.relatedQueries_top) });
  }
  return out;
}

/**
 * یک run: شروع → poll → (اگه طول کشید abort) → خوندنِ dataset.
 * خروجی: {started, succeeded, items, error}
 */
export async function runApifyActor(terms, { token, actor, geo }, { fetchImpl = fetch, deadlineMs = 7 * 60 * 1000, onPoll = () => {} } = {}) {
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const call = async (url, init = {}) => {
    const res = await fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(90_000) });
    if (!res.ok) {
      const err = new Error(`Apify HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  };
  let started = false;
  try {
    const maxCharge = Math.max(0.5, terms.length * 0.01).toFixed(2); // سقفِ هزینه‌ی همین run
    const timeoutSec = Math.round(deadlineMs / 1000);
    const startUrl = `${API}/acts/${encodeURIComponent(actor.replace("/", "~")).replace("%7E", "~")}/runs?timeout=${timeoutSec}&maxItems=${terms.length}&maxTotalChargeUsd=${maxCharge}`;
    let run = (await call(startUrl, {
      method: "POST",
      body: JSON.stringify({ searchTerms: terms, isMultiple: false, timeRange: "today 1-m", geo, maxRequestRetries: 3 }),
    })).data;
    started = true;
    const t0 = Date.now();
    while (!DONE.has(run.status) && Date.now() - t0 < deadlineMs) {
      onPoll(Math.round((Date.now() - t0) / 1000));
      run = (await call(`${API}/actor-runs/${run.id}?waitForFinish=30`)).data;
    }
    if (!DONE.has(run.status)) {
      await call(`${API}/actor-runs/${run.id}/abort`, { method: "POST" }).catch(() => {});
    }
    const items = await call(`${API}/datasets/${run.defaultDatasetId}/items?clean=true&format=json`);
    return { started, succeeded: run.status === "SUCCEEDED", items, error: run.status === "SUCCEEDED" ? null : `run ${run.status}` };
  } catch (err) {
    return { started, succeeded: false, items: [], error: err.message, status: err.status };
  }
}

/**
 * کش + بودجه + run.
 * store: { getCached(terms) → Map(term→{data,fetchedAt}), putCached(term,data,now),
 *          getUsage(now) → {month, today}, addUsage(kind,n,now) }
 *   month = کلِ عبارت‌هایِ ماه؛ today = عبارت‌هایِ «interest»ِ امروز
 * @returns {{results: Map, fetched:number, cached:number, note:string|null}}  هیچ‌وقت throw نمی‌کنه
 */
export async function apifyTrends(terms, { kind, config, store, fetchImpl, now = new Date(), deadlineMs, onPoll }) {
  const results = new Map();
  let cached = 0;
  try {
    if (!config.enabled) return { results, fetched: 0, cached, note: null };
    const unique = [...new Set(terms.map(normalizeTerm).filter(Boolean))];
    const hits = await store.getCached(unique);
    const maxAge = config.ttlHours[kind] * 3600_000;
    const missing = [];
    for (const term of unique) {
      const hit = hits.get(term);
      if (hit && now - new Date(hit.fetchedAt) < maxAge) {
        results.set(term, hit.data);
        cached++;
      } else missing.push(term);
    }
    if (missing.length === 0) return { results, fetched: 0, cached, note: null };

    const usage = await store.getUsage(now);
    let allowed = Math.max(0, config.monthlyCap - usage.month);
    if (kind === "interest") allowed = Math.min(allowed, Math.max(0, config.dailyInterestCap - usage.today));
    const batch = missing.slice(0, allowed);
    if (batch.length === 0) {
      const monthly = usage.month >= config.monthlyCap;
      return { results, fetched: 0, cached, note: `Apify: سقفِ ${monthly ? "ماهانه" : "روزانه"} پر شده — فقط از کش استفاده شد.` };
    }

    // رزرو قبل از run (محافظه‌کارانه): از لحظه‌ی شروع ممکنه هزینه بخوره
    await store.addUsage(kind, batch.length, now);
    const run = await runApifyActor(batch, config, { fetchImpl, deadlineMs, onPoll });
    if (!run.started) await store.addUsage(kind, -batch.length, now);

    const parsed = parseApifyItems(run.items);
    for (const term of batch) {
      const data = parsed.get(term) || (run.succeeded && parsed.size > 0 ? { series: [], rising: [], top: [] } : null);
      if (!data) continue;
      await store.putCached(term, data, now);
      results.set(term, data);
    }

    let note = null;
    if (run.error) {
      const why =
        run.status === 401 || run.status === 403 ? "توکن رد شد (APIFY_TOKEN رو چک کن)"
        : run.status === 402 ? "اعتبارِ حساب تموم شده"
        : run.error;
      note = `Apify: ${why}.`;
    } else if (parsed.size === 0) {
      note = "Apify: run موفق بود ولی هیچ نتیجه‌ی قابل‌خوندنی نداشت.";
    }
    return { results, fetched: parsed.size, cached, note };
  } catch (err) {
    return { results, fetched: 0, cached, note: `Apify: ${err.message}` };
  }
}
