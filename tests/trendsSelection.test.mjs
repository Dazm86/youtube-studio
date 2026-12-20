// tests/trendsSelection.test.mjs — node tests/trendsSelection.test.mjs (بدونِ node_modules/DB/شبکه)
import assert from "node:assert/strict";
import { selectTopics, buildThresholdLadder } from "../src/lib/trends/selection.js";
import { assessSourceHealth, NEUTRAL_SCORE_CEILING } from "../src/lib/trends/health.js";
import {
  seedCoverage, pickLeastCoveredSeeds, heuristicEvergreenTopics, generateEvergreenTopics,
} from "../src/lib/trends/evergreen.js";
import { computeOwnPerformanceBoost } from "../src/lib/trends/feedback.js";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n${e.stack}`); process.exitCode = 1; }
}
const T = (topic, scoreTotal, extra = {}) => ({ topic, finalTopic: topic, scoreTotal, ...extra });
const BASE = { existingTexts: [], minScore: 75, topN: 20, minTopics: 1 };

await test("ladder: ۷۵ → ۶۵ → ۵۵ → ۴۵", () => {
  assert.deepEqual(buildThresholdLadder(75, 10, 45), [75, 65, 55, 45]);
  assert.deepEqual(buildThresholdLadder(40, 10, 45), [40]);
});

await test("selectTopics: واجدِ شرایط هست → رفتارِ قبلی (همه تا topN، tier=normal)", () => {
  const scored = [T("calm morning routine tips", 90), T("stop overthinking at night", 80), T("weak idea about gratitude journals", 60)];
  const r = selectTopics({ ...BASE, scored });
  assert.equal(r.tier, "normal");
  assert.deepEqual(r.topics.map((t) => t.topic), ["calm morning routine tips", "stop overthinking at night"]);
  assert.ok(r.topics.every((t) => t.selectionTier === "normal" && t.thresholdUsed === 75));
});

await test("selectTopics: هیچ‌کس ≥۷۵ نیست → آستانه پله‌پله کم می‌شه (relaxed)", () => {
  const scored = [T("calm morning routine tips", 68), T("stop overthinking at night", 57), T("tiny weak idea topic here", 30)];
  const r = selectTopics({ ...BASE, scored });
  assert.equal(r.tier, "relaxed");
  assert.equal(r.thresholdUsed, 65);
  assert.deepEqual(r.topics.map((t) => t.topic), ["calm morning routine tips"]);
});

await test("selectTopics: همه زیرِ کف → بهترینِ باقی‌مانده (fallback)", () => {
  const scored = [T("calm morning routine tips", 38), T("stop overthinking at night", 20)];
  const r = selectTopics({ ...BASE, scored });
  assert.equal(r.tier, "fallback");
  assert.equal(r.topics.length, 1);
  assert.equal(r.topics[0].topic, "calm morning routine tips");
  assert.equal(r.topics[0].selectionTier, "fallback");
});

await test("selectTopics: سقفِ ۵۷ (منابع خراب) هم حداقل یک موضوع می‌ده", () => {
  const scored = [T("calm morning routine tips", NEUTRAL_SCORE_CEILING), T("stop overthinking at night", 50)];
  const r = selectTopics({ ...BASE, scored });
  assert.equal(r.tier, "relaxed");
  assert.equal(r.topics[0].topic, "calm morning routine tips");
});

await test("selectTopics: تکراری اول حذف می‌شه، پس جایگزین تازه انتخاب می‌شه", () => {
  const scored = [T("stop overthinking at night", 90), T("calm morning routine tips", 70)];
  const r = selectTopics({
    ...BASE, scored,
    existingTexts: ["How to Stop Overthinking at Night (3 Steps)"],
  });
  assert.equal(r.skipped.length, 1);
  // ۹۰ تکراریه → حذف؛ ۷۰ زیرِ ۷۵ ولی تنها گزینه‌ی تازه‌ست → relaxed
  assert.equal(r.tier, "relaxed");
  assert.deepEqual(r.topics.map((t) => t.topic), ["calm morning routine tips"]);
});

await test("selectTopics: همه تکراری یا بدونِ کاندید → none؛ minTopics=0 → رفتارِ قدیمی", () => {
  assert.equal(selectTopics({ ...BASE, scored: [] }).tier, "none");
  const dup = selectTopics({ ...BASE, scored: [T("stop overthinking at night", 90)], existingTexts: ["stop overthinking at night"] });
  assert.equal(dup.tier, "none");
  assert.equal(dup.topics.length, 0);
  const legacy = selectTopics({ ...BASE, minTopics: 0, scored: [T("calm morning routine tips", 60)] });
  assert.equal(legacy.tier, "none");
  assert.equal(legacy.topics.length, 0);
});

await test("selectTopics: سقفِ تعداد در relaxed، و topN در normal", () => {
  const names = [
    "breathing exercise before presentations", "journaling prompts for sunday evening", "walking meditation around campus",
    "gratitude jar family tradition", "minimalist desk setup focus", "cold shower discipline challenge",
    "forest bathing weekend plan", "boundaries with coworkers script", "perfectionism recovery steps",
    "social media fasting week", "sleep hygiene teenage students", "body scan before sleep",
  ];
  const many = names.map((n, i) => T(n, 70 - i * 0.1));
  const r = selectTopics({ ...BASE, scored: many, relaxedMax: 5 });
  assert.equal(r.tier, "relaxed");
  assert.equal(r.topics.length, 5);
  const normal = selectTopics({ ...BASE, scored: many.map((t) => ({ ...t, scoreTotal: 90 })), topN: 3 });
  assert.equal(normal.topics.length, 3);
});

await test("assessSourceHealth: همه سالم → بدونِ هشدار", () => {
  const ok = Array.from({ length: 5 }, () => ({ interestSeries: new Array(30).fill(1), youtubeTotalResults: 500, aiFallback: false }));
  const h = assessSourceHealth(ok, { hasYoutubeKey: true, seedCount: 18, trendsRelatedCount: 12, minScore: 75 });
  assert.deepEqual(h.warnings, []);
});

await test("assessSourceHealth: Trends و یوتیوب خراب → هشدار + هشدارِ سقفِ امتیاز", () => {
  const bad = Array.from({ length: 5 }, () => ({ interestSeries: [], youtubeTotalResults: null, youtubeError: "search HTTP 403" }));
  const h = assessSourceHealth(bad, { hasYoutubeKey: true, seedCount: 18, trendsRelatedCount: 0, youtubeError: "search HTTP 403", minScore: 75 });
  const sources = h.warnings.map((w) => w.source);
  assert.ok(sources.includes("google_trends") && sources.includes("youtube") && sources.includes("scoring"));
  assert.match(h.warnings.find((w) => w.source === "youtube").message, /سهمیه/);
  assert.equal(h.degraded.trends, true);
  assert.equal(NEUTRAL_SCORE_CEILING, 57);
});

await test("assessSourceHealth: بدونِ کلیدِ یوتیوب، و AI خراب", () => {
  const list = Array.from({ length: 4 }, () => ({ interestSeries: new Array(30).fill(1), youtubeTotalResults: null, aiFallback: true }));
  const h = assessSourceHealth(list, { hasYoutubeKey: false, seedCount: 5, trendsRelatedCount: 3, minScore: 75 });
  assert.ok(h.warnings.some((w) => w.source === "youtube" && /YOUTUBE_API_KEY/.test(w.message)));
  assert.ok(h.warnings.some((w) => w.source === "ai"));
  assert.ok(!h.warnings.some((w) => w.source === "scoring")); // Trends سالمه
});

const SEEDS = ["morning routine", "anxiety relief", "stoicism", "digital detox"];

await test("seedCoverage / pickLeastCoveredSeeds: seedِ پوشش‌داده‌شده آخر می‌ره", () => {
  const existing = ["A calm morning routine for anxious people", "My morning routine reset", "Digital detox weekend"];
  assert.equal(seedCoverage("morning routine", existing), 2);
  assert.equal(seedCoverage("stoicism", existing), 0);
  const picked = pickLeastCoveredSeeds(SEEDS, existing, 2, 0);
  assert.ok(!picked.includes("morning routine"));
  assert.equal(picked.length, 2);
  // چرخشِ روزانه: تساوی‌ها جابه‌جا می‌شن
  assert.notDeepEqual(pickLeastCoveredSeeds(SEEDS, [], 1, 0), pickLeastCoveredSeeds(SEEDS, [], 1, 1));
});

await test("generateEvergreenTopics: خروجیِ AI پارس، فیلتر، و برچسب‌گذاری می‌شه", async () => {
  const generate = async () => `Sure! [
    {"topic":"How to build a calm evening wind down routine","angle":"small steps","suggestedFormat":"long","theme":"stoicism"},
    {"topic":"x","angle":""},
    {"topic":"Why anxiety relief starts with your breathing pace","angle":"slow exhale","suggestedFormat":"weird","theme":"anxiety relief"}
  ]`;
  const r = await generateEvergreenTopics({ seeds: SEEDS, existingTexts: [], n: 3, generate });
  assert.equal(r.length, 2);
  assert.ok(r.every((t) => t.selectionTier === "evergreen" && t.scoreTotal === 0 && t.scoreSearchGrowth === null));
  assert.equal(r[1].suggestedFormat, "both"); // مقدارِ نامعتبر
});

await test("generateEvergreenTopics: AI خراب → قالبِ ساده؛ تکراری حذف", async () => {
  const boom = async () => { throw new Error("down"); };
  const r = await generateEvergreenTopics({ seeds: SEEDS, existingTexts: [], n: 2, generate: boom });
  assert.equal(r.length, 2);
  assert.ok(r.every((t) => t.topic.length > 10));
  // همه‌ی خروجی‌هایِ قالبی با موجودها تطبیق داره → خالی (ولی throw نمی‌کنه)
  const all = heuristicEvergreenTopics(pickLeastCoveredSeeds(SEEDS, [], 2), 2).map((x) => x.topic);
  const none = await generateEvergreenTopics({ seeds: SEEDS, existingTexts: all, n: 2, generate: boom });
  assert.equal(none.length, 0);
  assert.deepEqual(await generateEvergreenTopics({ seeds: [], existingTexts: [], n: 2, generate: boom }), []);
});

await test("computeOwnPerformanceBoost: شبیهِ ویدیوی موفق → پاداش؛ نامرتبط → ۰", () => {
  const top = [{ title: "How to Stop Overthinking at Night (3 Steps)" }, { title: "Stoic habits for a calm morning" }];
  const b = computeOwnPerformanceBoost("stop overthinking at night", top);
  assert.ok(b.boost >= 4 && b.boost <= 5, String(b.boost));
  assert.match(b.matchedTitle, /Overthinking/);
  assert.equal(computeOwnPerformanceBoost("best pasta recipes ever", top).boost, 0);
  assert.equal(computeOwnPerformanceBoost("anything here", []).boost, 0);
  // ویدیوی پنجمِ لیست کمتر از اولی وزن می‌گیره
  const t2 = [{ title: "unrelated first video title" }, { title: "stop overthinking at night" }];
  assert.ok(computeOwnPerformanceBoost("stop overthinking at night", t2).boost < 5);
});

console.log(`\n${passed} تست موفق`);
