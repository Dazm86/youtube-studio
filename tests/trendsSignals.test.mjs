// tests/trendsSignals.test.mjs — node tests/trendsSignals.test.mjs (بدونِ node_modules/DB/شبکه)
import assert from "node:assert/strict";
import { outlierRatio, pickOutliers, outlierBonus, cleanVideoTitle } from "../src/lib/trends/outliers.js";
import { parseSuggestions, fetchAutocomplete } from "../src/lib/trends/sources/autocomplete.js";
import { scoreViewGrowth } from "../src/lib/trends/scoring.js";
import { pickRotatingSeeds } from "../src/lib/trends/candidates.js";
import { sanitizeTitleAngles } from "../src/lib/trends/titleAngles.js";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n${e.stack}`); process.exitCode = 1; }
}

await test("outlierRatio: کانالِ خیلی کوچک کفِ ۱۰۰۰ می‌گیره؛ ورودیِ نامعتبر null", () => {
  assert.equal(outlierRatio(50000, 5000), 10);
  assert.equal(outlierRatio(50000, 10), 50); // نه ۵۰۰۰
  assert.equal(outlierRatio("x", 5), null);
  assert.equal(outlierRatio(100, -1), null);
});

await test("pickOutliers: فقط کانالِ کوچک + بازدیدِ کافی + ratio≥۵، مرتب‌شده", () => {
  const items = [
    { title: "a", views: 90000, subscribers: 3000 },    // 30x ✔
    { title: "b", views: 40000, subscribers: 4000 },    // 10x ✔
    { title: "c", views: 900000, subscribers: 800000 }, // کانالِ بزرگ ✘
    { title: "d", views: 1500, subscribers: 100 },      // بازدیدِ کم ✘
    { title: "e", views: 20000, subscribers: 15000 },   // 1.3x ✘
    { title: "f", views: 20000, subscribers: null },    // subs مخفی ✘
  ];
  const r = pickOutliers(items);
  assert.deepEqual(r.map((x) => x.title), ["a", "b"]);
  assert.equal(r[0].outlierRatio, 30);
  assert.equal(pickOutliers(items, { limit: 1 }).length, 1);
});

await test("outlierBonus: ۰..۶ و بدونِ داده = ۰", () => {
  assert.equal(outlierBonus([]), 0);
  assert.equal(outlierBonus([{ views: 5000, outlierRatio: null }]), 0);
  assert.equal(outlierBonus([{ views: 5000, outlierRatio: 1.5 }]), 0);
  assert.equal(outlierBonus([{ views: 100000, outlierRatio: 20 }]), 6);
  const mid = outlierBonus([{ views: 100000, outlierRatio: 6 }]);
  assert.ok(mid > 0 && mid < 6, String(mid));
  assert.equal(outlierBonus([{ views: 500, outlierRatio: 40 }]), 0); // بازدیدِ کم
});

await test("cleanVideoTitle: هشتگ، ایموجی، براکتِ تبلیغاتی و نامِ کانال حذف", () => {
  assert.equal(cleanVideoTitle("I Tried Cold Showers for 30 Days 🧊 #selfimprovement | Calm Co"), "I Tried Cold Showers for 30 Days");
  assert.equal(cleanVideoTitle("Stop Overthinking [FREE GUIDE] (2026)"), "Stop Overthinking");
  assert.equal(cleanVideoTitle(null), "");
});

await test("scoreViewGrowth: بدونِ داده‌ی subs دقیقاً مثلِ قبل؛ با outlier تا ۲۵ بالا می‌ره", () => {
  const plain = [{ viewsPerDay: 750 }, { viewsPerDay: 700 }];
  const base = scoreViewGrowth(plain);
  assert.equal(base, 13); // 0.5*25 = 12.5 → 13 (همون محاسبه‌ی قبلی)
  const boosted = scoreViewGrowth([{ viewsPerDay: 750, views: 90000, outlierRatio: 30 }, { viewsPerDay: 700 }]);
  assert.equal(boosted, 19);
  const capped = scoreViewGrowth([{ viewsPerDay: 5000, views: 90000, outlierRatio: 30 }]);
  assert.equal(capped, 25);
  assert.equal(scoreViewGrowth([]), 10);
});

await test("parseSuggestions: فرمتِ firefox، حذفِ تکراری/غیرلاتین/خودِ کلیدواژه", () => {
  const json = ["anxiety relief", ["anxiety relief", "anxiety relief music", "Anxiety Relief Music", "اضطراب", "anxiety relief breathing", ""], []];
  assert.deepEqual(parseSuggestions(json, "anxiety relief"), ["anxiety relief music", "anxiety relief breathing"]);
  assert.deepEqual(parseSuggestions(null), []);
  assert.deepEqual(parseSuggestions({ a: 1 }), []);
});

await test("fetchAutocomplete: موفق، HTTP خطا و شبکه‌ی خراب (هیچ‌وقت throw نمی‌کنه)", async () => {
  const ok = async () => ({ ok: true, json: async () => ["x", ["x one", "x two", "x three"]] });
  assert.deepEqual(await fetchAutocomplete("x", { fetchImpl: ok, limit: 2 }), ["x one", "x two"]);
  const bad = async () => ({ ok: false, status: 429 });
  assert.deepEqual(await fetchAutocomplete("x", { fetchImpl: bad }), []);
  const boom = async () => { throw new Error("network"); };
  assert.deepEqual(await fetchAutocomplete("x", { fetchImpl: boom }), []);
});

await test("pickRotatingSeeds: n تا بدونِ تکرار، با چرخشِ روزانه همه‌ی seedها نوبت می‌گیرن", () => {
  const seeds = ["a", "b", "c", "d", "e", "f"];
  const day0 = pickRotatingSeeds(seeds, 2, 0);
  const day1 = pickRotatingSeeds(seeds, 2, 1);
  assert.equal(day0.length, 2);
  assert.notDeepEqual(day0, day1);
  const seen = new Set();
  for (let d = 0; d < 3; d++) pickRotatingSeeds(seeds, 2, d).forEach((s) => seen.add(s));
  assert.equal(seen.size, 6);
  assert.deepEqual(pickRotatingSeeds(["a"], 5, 3), ["a"]);
  assert.deepEqual(pickRotatingSeeds([], 2, 0), []);
});

await test("sanitizeTitleAngles: حداکثر ۳، بدونِ تکراری/کوتاه، رشته‌ی طولانی بریده", () => {
  const raw = [
    { style: "Question", title: "Why does your mind race at 3am?" },
    { style: "list", title: "why does your mind race at 3am?" },
    { style: "list", title: "x" },
    { style: "story", title: "I stopped overthinking in 7 days — here is how " + "a".repeat(200) },
    { style: "myth", title: "The overthinking myth nobody tells you" },
    { style: "extra", title: "A fourth title that should be dropped" },
  ];
  const r = sanitizeTitleAngles(raw);
  assert.equal(r.length, 3);
  assert.equal(r[0].style, "question");
  assert.ok(r.every((a) => a.title.length <= 100));
  assert.deepEqual(sanitizeTitleAngles("nope"), []);
  assert.deepEqual(sanitizeTitleAngles(null), []);
});

console.log(`\n${passed} تست موفق`);
