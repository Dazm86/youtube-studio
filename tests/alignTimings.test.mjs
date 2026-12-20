// tests/alignTimings.test.mjs — node tests/alignTimings.test.mjs
import assert from "node:assert/strict";
import {
  tokenize,
  alignWordTimes,
  distributeDurationsFromWordTimes,
  sentenceDurationsFromWordTimes,
} from "../src/lib/script/alignTimings.js";

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n${e.stack}`); process.exitCode = 1; }
}

const words = tokenize("Take a slow breath in. Let it go, gently.");
const chunks = [
  { text: "Take a slow breath in.", startSec: 0.04, endSec: 2.0 },
  { text: "Let it go, gently.", startSec: 2.6, endSec: 4.0 },
];
const ones = words.map(() => 1);

test("alignWordTimes: هر کلمه زمانِ یکنوا داخلِ جمله‌ی خودش می‌گیره", () => {
  const t = alignWordTimes(words, chunks, ones);
  assert.equal(t.length, words.length);
  assert.ok(Math.abs(t[0].start - 0.04) < 1e-9);
  assert.ok(Math.abs(t[4].end - 2.0) < 1e-9); // «in.»
  assert.ok(Math.abs(t[5].start - 2.6) < 1e-9); // «Let»
  assert.ok(Math.abs(t[words.length - 1].end - 4.0) < 1e-9);
  for (let i = 1; i < t.length; i++) assert.ok(t[i].start >= t[i - 1].start && t[i].end >= t[i].start);
});

test("alignWordTimes: کلمه‌ی چندتوکنی (ADHD → A D H D) یک بازه‌ی چندبرابر می‌گیره", () => {
  const w = tokenize("I have ADHD today.");
  const c = [{ text: "I have A D H D today.", startSec: 0, endSec: 3 }];
  const t = alignWordTimes(w, c, [1, 1, 4, 1]);
  assert.equal(t.length, 4);
  assert.ok(t[2].end - t[2].start > t[1].end - t[1].start);
  assert.ok(Math.abs(t[3].end - 3) < 1e-9);
});

test("alignWordTimes: عدمِ تطابقِ تعدادِ توکن → null (استفاده از تخمین)", () => {
  assert.equal(alignWordTimes(words, chunks, words.map(() => 2)), null);
  assert.equal(alignWordTimes(words, [], ones), null);
  assert.equal(alignWordTimes(words, chunks, ones.slice(1)), null);
  assert.equal(alignWordTimes(words, [{ text: "x", startSec: 3, endSec: 2 }], ones), null);
  // جمله‌ها نباید هم‌پوشانی داشته باشن
  assert.equal(alignWordTimes(words, [chunks[1], chunks[0]], ones), null);
});

test("distributeDurationsFromWordTimes: مرزها وسطِ مکثِ واقعی می‌افتن و جمع = کلِ مدت", () => {
  const t = alignWordTimes(words, chunks, ones);
  const r = distributeDurationsFromWordTimes(words, t, 2, 4.2);
  assert.equal(r.durations.length, 2);
  // ۹ کلمه، ۲ بخش: کلمه‌ی ۰-۴ و ۵-۹؛ مرز = وسطِ [2.0, 2.6] = 2.3
  assert.ok(Math.abs(r.durations[0] - 2.3) < 1e-9, String(r.durations[0]));
  assert.ok(Math.abs(r.durations[0] + r.durations[1] - 4.2) < 1e-9);
  assert.equal(r.captions[0], "Take a slow breath in.");
  assert.equal(r.captions[1], "Let it go, gently.");
  assert.deepEqual(r.ranges, [[0, 4], [5, 8]].map((x) => x));
});

test("distributeDurationsFromWordTimes: بخشِ خالی یا خیلی کوتاه → null", () => {
  const t = alignWordTimes(words, chunks, ones);
  assert.equal(distributeDurationsFromWordTimes(words, t, 50, 4.2), null); // بخش بیشتر از کلمه
  assert.equal(distributeDurationsFromWordTimes(words, t, 0, 4.2), null);
  assert.equal(distributeDurationsFromWordTimes(words, t, 2, 0), null);
  assert.equal(distributeDurationsFromWordTimes(words, t.slice(1), 2, 4.2), null);
});

test("sentenceDurationsFromWordTimes: مدتِ هر جمله از زمانِ واقعی", () => {
  const t = alignWordTimes(words, chunks, ones);
  const d = sentenceDurationsFromWordTimes(["Take a slow breath in.", "Let it go, gently."], t, 4.2);
  assert.ok(Math.abs(d[0] - 2.3) < 1e-9);
  assert.ok(Math.abs(d[0] + d[1] - 4.2) < 1e-9);
  assert.equal(sentenceDurationsFromWordTimes(["a b", "c"], t, 4.2), null); // تعدادِ کلمه نمی‌خونه
});

console.log(`\n${passed} تست موفق`);
