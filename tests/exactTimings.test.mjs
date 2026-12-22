// tests/exactTimings.test.mjs — node tests/exactTimings.test.mjs
// زنجیره‌ی کاملِ هم‌ترازی با دیکشنریِ تلفظِ واقعی (providers/pronunciation.js)
import assert from "node:assert/strict";
import { buildExactTimings, tokenize } from "../src/lib/script/alignTimings.js";
import { applyPronunciations } from "../src/lib/providers/pronunciation.js";

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n${e.stack}`); process.exitCode = 1; }
}

// شبیه‌سازیِ Kokoro: متنِ *تلفظی* رو جمله‌به‌جمله می‌شکنه و برایِ هر جمله ۰.۳ ثانیه مکث می‌ذاره
function fakeChunks(spokenText, secPerToken = 0.3, gap = 0.35) {
  const sentences = spokenText.match(/[^.!?]+[.!?]+|\S[^.!?]*$/g).map((s) => s.trim());
  let t = 0.04;
  return sentences.map((text) => {
    const n = tokenize(text).length;
    const startSec = t;
    const endSec = t + n * secPerToken;
    t = endSec + gap;
    return { text, startSec, endSec };
  });
}

const SCRIPT =
  "People with ADHD often feel overwhelmed. Take a slow breath, e.g. in through the nose. " +
  "You are safe here. Let the day go, gently and slowly.";

test("اسکریپت با مخفف (ADHD، e.g.) هم‌تراز می‌شه و زمان‌ها به ترتیب‌ان", () => {
  const spoken = applyPronunciations(SCRIPT);
  assert.notEqual(spoken, SCRIPT); // دیکشنری واقعاً چیزی عوض کرده
  const chunks = fakeChunks(spoken);
  const total = chunks[chunks.length - 1].endSec + 0.12;
  const r = buildExactTimings({ script: SCRIPT, chunks, imageCount: 5, totalDuration: total, spokenForm: applyPronunciations });
  assert.ok(r, "باید هم‌تراز بشه");
  assert.equal(r.wordTimes.length, tokenize(SCRIPT).length);
  assert.equal(r.durations.length, 5);
  assert.ok(Math.abs(r.durations.reduce((a, b) => a + b, 0) - total) < 1e-6);
  for (let i = 1; i < r.wordTimes.length; i++) assert.ok(r.wordTimes[i].start >= r.wordTimes[i - 1].start);
  // «ADHD» (۴ توکن) بازه‌ی بلندتری از «People» (۱ توکن) داره
  const iA = tokenize(SCRIPT).indexOf("ADHD");
  assert.ok(r.wordTimes[iA].end - r.wordTimes[iA].start > 1.5 * (r.wordTimes[0].end - r.wordTimes[0].start));
});

test("بدونِ spokenForm (اسکریپتِ بدونِ مخفف) هم کار می‌کنه", () => {
  const script = "Breathe in slowly. Hold it gently. Let it go.";
  const chunks = fakeChunks(script);
  const r = buildExactTimings({ script, chunks, imageCount: 3, totalDuration: chunks[2].endSec + 0.1 });
  assert.ok(r);
  assert.equal(r.ranges.length, 3);
});

test("عدمِ تطابقِ متن (splitter چیزی اضافه/کم کرد) → null", () => {
  const spoken = applyPronunciations(SCRIPT);
  const chunks = fakeChunks(spoken);
  chunks[1] = { ...chunks[1], text: chunks[1].text + " extra" };
  assert.equal(
    buildExactTimings({ script: SCRIPT, chunks, imageCount: 5, totalDuration: 30, spokenForm: applyPronunciations }),
    null
  );
});

test("زمانِ آخرین کلمه بیشتر از طولِ صدا → null (داده مشکوک)", () => {
  const spoken = applyPronunciations(SCRIPT);
  const chunks = fakeChunks(spoken);
  assert.equal(
    buildExactTimings({ script: SCRIPT, chunks, imageCount: 5, totalDuration: 3, spokenForm: applyPronunciations }),
    null
  );
});

test("اسکریپتِ خالی یا بدونِ chunk → null", () => {
  assert.equal(buildExactTimings({ script: "", chunks: [], imageCount: 3, totalDuration: 5 }), null);
  assert.equal(buildExactTimings({ script: "a b c", chunks: [], imageCount: 3, totalDuration: 5 }), null);
});

console.log(`\n${passed} تست موفق`);

// ---- ۲۰۲۶-۱۲-۲۱: مرزِ بخش‌ها به نقطه‌گذاری می‌چسبه، با کلمه‌ی معلق تموم نمی‌شه ----
import { computeSegmentStarts, rangesFromStarts, boundaryScore } from "../src/lib/script/segmentBoundaries.js";
import { distributeDurations } from "../src/lib/script/timing.js";
{
  const text = "You feel stressed and tired. Okay, here's the part that changes everything for you. Take one slow breath in, and let it go. Notice the tension melt. I used to skip this, and it changed my whole day. Tell me below, and hit follow for more quick calm tools.";
  const words = text.split(/\s+/);
  const base = computeSegmentStarts(words, 5, { window: 0 });
  const snapped = computeSegmentStarts(words, 5);
  const endsDangling = (starts) => starts.slice(1).filter((p) => boundaryScore(words, p) < 0).length;
  assert.ok(endsDangling(snapped) <= endsDangling(base), "snapping نباید بدتر کنه");
  assert.equal(endsDangling(snapped), 0);
  assert.equal(snapped.length, 5);
  assert.equal(snapped[0], 0);
  for (let i = 1; i < 5; i++) assert.ok(snapped[i] > snapped[i - 1]);
  // پوششِ کامل: هیچ کلمه‌ای گم/تکراری نمی‌شه
  const r = distributeDurations(text, 5, 30);
  assert.equal(r.captions.join(" "), words.join(" "));
  assert.equal(r.durations.length, 5);
  assert.ok(Math.abs(r.durations.reduce((a, b) => a + b, 0) - 30) < 1e-9);
  // مرزها نسبت به تقسیمِ هم‌اندازه حداکثر ۳ کلمه جابه‌جا شدن
  snapped.forEach((p, i) => assert.ok(Math.abs(p - base[i]) <= 3));
  // کلمه‌ی کمتر از بخش → رفتارِ قبلی (بدونِ خطا)
  assert.deepEqual(computeSegmentStarts(["a", "b"], 5).filter((v) => v === -1).length > 0, true);
  assert.deepEqual(rangesFromStarts([0, 3], 6), [[0, 2], [3, 5]]);
  console.log("segmentBoundaries: همه‌ی چک‌ها موفق");
}
