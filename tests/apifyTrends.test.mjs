// tests/apifyTrends.test.mjs — node tests/apifyTrends.test.mjs (بدونِ شبکه/DB)
import assert from "node:assert/strict";
import { apifyConfig, apifyTrends, parseApifyItems, normalizeTerm, runApifyActor } from "../src/lib/trends/sources/apifyTrends.js";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n${e.stack}`); process.exitCode = 1; }
}

function memStore() {
  const cache = new Map();
  const usage = [];
  return {
    cache, usage,
    async getCached(terms) { return new Map(terms.filter((t) => cache.has(t)).map((t) => [t, cache.get(t)])); },
    async putCached(term, data, now) { cache.set(term, { data, fetchedAt: now }); },
    async getUsage(now) {
      const d = now.toISOString().slice(0, 10);
      return {
        month: usage.filter((u) => u.day.slice(0, 7) === d.slice(0, 7)).reduce((a, u) => a + u.n, 0),
        today: usage.filter((u) => u.day === d && u.kind === "interest").reduce((a, u) => a + u.n, 0),
      };
    },
    async addUsage(kind, n, now) { usage.push({ kind, n, day: now.toISOString().slice(0, 10) }); },
  };
}

const item = (term) => ({
  searchTerm: term,
  interestOverTime_timelineData: [1, 2, 3, 4, 5, 6, 7].map((i) => ({ time: String(1700000000 + i * 86400), value: [i * 10], hasData: [true] })),
  relatedQueries_rising: [{ query: `${term} for sleep`, value: 4250 }],
  relatedQueries_top: [{ query: `${term} app`, value: 100 }],
});

function fakeFetch({ startStatus = 201, runStatus = "SUCCEEDED", calls = [] } = {}) {
  let terms = [];
  return async (url, init = {}) => {
    calls.push({ url, init });
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (url.includes("/runs?")) {
      if (startStatus >= 400) return { ok: false, status: startStatus, json: async () => ({}) };
      terms = JSON.parse(init.body).searchTerms;
      return ok({ data: { id: "r1", status: "RUNNING", defaultDatasetId: "d1" } });
    }
    if (url.includes("/actor-runs/")) return ok({ data: { id: "r1", status: runStatus, defaultDatasetId: "d1" } });
    if (url.includes("/datasets/")) return ok(terms.map(item));
    throw new Error("unexpected " + url);
  };
}

const CFG = apifyConfig({ APIFY_TOKEN: "tok_secret" });
const NOW = new Date("2026-12-22T10:00:00Z");

await test("apifyConfig: بدونِ توکن خاموش؛ پیش‌فرض‌هایِ بودجه", () => {
  assert.equal(apifyConfig({}).enabled, false);
  assert.equal(CFG.monthlyCap, 1200);
  assert.equal(CFG.dailyInterestCap, 10);
  assert.equal(apifyConfig({ APIFY_TOKEN: "x", APIFY_TRENDS_MONTHLY_CAP: "0" }).monthlyCap, 0);
});

await test("parseApifyItems: سری (ms)، rising/top؛ ورودیِ خراب → خالی", () => {
  const m = parseApifyItems([item("Box Breathing"), null, { foo: 1 }]);
  const d = m.get("box breathing");
  assert.equal(d.series.length, 7);
  assert.equal(d.series[0].time, (1700000000 + 86400) * 1000);
  assert.deepEqual(d.rising[0], { query: "Box Breathing for sleep", value: 4250 });
  assert.equal(parseApifyItems({}).size, 0);
  assert.equal(normalizeTerm("  A,  b "), "a b");
});

await test("runApifyActor: توکن فقط تو هدر، سقفِ هزینه تو URL", async () => {
  const calls = [];
  const r = await runApifyActor(["a", "b"], CFG, { fetchImpl: fakeFetch({ calls }) });
  assert.equal(r.succeeded, true);
  assert.equal(r.items.length, 2);
  assert.match(calls[0].url, /\/acts\/apify~google-trends-scraper\/runs\?.*maxItems=2&maxTotalChargeUsd=0\.50/);
  assert.ok(calls.every((c) => !c.url.includes("tok_secret")));
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok_secret");
});

await test("apifyTrends: سقفِ روزانه ۱۰، بعدش فقط کش (بدونِ runِ تازه)", async () => {
  const store = memStore();
  const calls = [];
  const terms = Array.from({ length: 14 }, (_, i) => `term ${i}`);
  const a = await apifyTrends(terms, { kind: "interest", config: CFG, store, fetchImpl: fakeFetch({ calls }), now: NOW });
  assert.equal(a.fetched, 10);
  assert.equal(a.results.size, 10);
  const n = calls.length;
  const b = await apifyTrends(terms, { kind: "interest", config: CFG, store, fetchImpl: fakeFetch({ calls }), now: NOW });
  assert.equal(calls.length, n);
  assert.equal(b.cached, 10);
  assert.match(b.note, /روزانه/);
  // روزِ بعد: ۴ تایِ باقی‌مونده؛ کشِ ۷۲ ساعته هنوز معتبره
  const c = await apifyTrends(terms, { kind: "interest", config: CFG, store, fetchImpl: fakeFetch({}), now: new Date("2026-12-23T10:00:00Z") });
  assert.equal(c.fetched, 4);
  assert.equal(c.cached, 10);
});

await test("apifyTrends: سقفِ ماهانه و انقضایِ کش", async () => {
  const store = memStore();
  const cfg = { ...CFG, monthlyCap: 3 };
  const a = await apifyTrends(["a", "b", "c", "d"], { kind: "related", config: cfg, store, fetchImpl: fakeFetch(), now: NOW });
  assert.equal(a.fetched, 3);
  const later = new Date("2026-12-30T11:00:00Z"); // بیشتر از ۷ روز
  const b = await apifyTrends(["a"], { kind: "related", config: cfg, store, fetchImpl: fakeFetch(), now: later });
  assert.equal(b.fetched, 0);
  assert.match(b.note, /ماهانه/);
});

await test("apifyTrends: توکنِ ردشده → مصرف برمی‌گرده، بدونِ throw و بدونِ لو رفتنِ توکن", async () => {
  const store = memStore();
  const r = await apifyTrends(["a"], { kind: "interest", config: CFG, store, fetchImpl: fakeFetch({ startStatus: 401 }), now: NOW });
  assert.equal(r.results.size, 0);
  assert.match(r.note, /توکن رد شد/);
  assert.ok(!r.note.includes("tok_secret"));
  assert.equal((await store.getUsage(NOW)).month, 0);
  assert.equal(store.cache.size, 0);
});

await test("apifyTrends: خطایِ store هم throw نمی‌کنه", async () => {
  const bad = { async getCached() { throw new Error("db down"); } };
  const r = await apifyTrends(["a"], { kind: "interest", config: CFG, store: bad, now: NOW });
  assert.match(r.note, /db down/);
});

console.log(`\n${passed} تست موفق`);
