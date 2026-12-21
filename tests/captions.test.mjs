// tests/captions.test.mjs — node tests/captions.test.mjs (بدونِ node_modules)
import assert from "node:assert/strict";
import {
  measureTextWidthPx,
  wrapCaptionText,
  wrapWordIndexes,
  balanceWrap,
  estimateWordTimes,
  normalizeWordTimes,
  buildCaptionAss,
} from "../src/lib/rendering/captions.js";

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n${e.stack}`); process.exitCode = 1; }
}

test("measureTextWidthPx: عرضِ شناخته‌شده‌ی DejaVu Bold (۴۸px)", () => {
  // ۲۰۲۶-۱۲-۱۹ با رندرِ واقعی راستی‌آزمایی شد (خطای <۲٪)
  assert.ok(Math.abs(measureTextWidthPx("Take a slow breath in,", 48) - 600.144) < 0.01);
  assert.equal(measureTextWidthPx("", 48), 0);
});

test("wrapCaptionText: همون رفتارِ قبلی (حریصانه)", () => {
  const lines = wrapCaptionText("Take a slow breath in, and let it go. You are", 48, 1280 * 0.92);
  assert.deepEqual(lines, ["Take a slow breath in, and let it go. You", "are"]);
});

test("balanceWrap: خطِ دوم تک‌کلمه (widow) نمی‌مونه", () => {
  const words = "Take a slow breath in, and let it go. You are".split(" ");
  const greedy = wrapWordIndexes(words, 48, 1280 * 0.92);
  assert.equal(greedy.length, 2);
  const bal = balanceWrap(words, greedy.flat(), 48, 1280 * 0.92, 2);
  assert.equal(bal.length, 2);
  assert.ok(bal[1].length >= 3, JSON.stringify(bal));
  // همه‌ی کلمه‌ها، به ترتیب، دقیقاً یک‌بار
  assert.deepEqual(bal.flat(), words.map((_, i) => i));
  // هیچ خطی از عرضِ مجاز بلندتر نیست
  for (const l of bal) assert.ok(measureTextWidthPx(l.map((i) => words[i]).join(" "), 48) <= 1280 * 0.92);
});

test("estimateWordTimes: یکنوا، از start تا end، کلمه‌ی بلندتر بیشتر", () => {
  const t = estimateWordTimes(["a", "extraordinary", "day."], 1, 4);
  assert.equal(t[0].start, 1);
  assert.equal(t[2].end, 4);
  for (let i = 1; i < t.length; i++) assert.ok(Math.abs(t[i].start - t[i - 1].end) < 1e-9);
  assert.ok(t[1].end - t[1].start > t[0].end - t[0].start);
});

test("normalizeWordTimes: بیرون از بازه و ناهمگن رو درست می‌کنه", () => {
  const n = normalizeWordTimes(
    [{ text: "a", start: -1, end: 0.5 }, { text: "b", start: 0.2, end: 9 }, { text: "c", start: NaN, end: NaN }],
    2
  );
  assert.equal(n[0].start, 0);
  assert.ok(n[1].start >= n[0].start && n[1].end <= 2);
  assert.ok(n[2].start >= n[1].start && n[2].end >= n[2].start && n[2].end <= 2);
});

const W = (list, from = 0, step = 0.4) =>
  list.map((text, i) => ({ text, start: from + i * step, end: from + (i + 1) * step }));

test("buildCaptionAss: هدر، استایل و یک Dialogue به‌ازایِ هر کلمه", () => {
  const words = W("Breathe in slowly now".split(" "));
  const { ass, pages } = buildCaptionAss({ words, durationSec: 1.6, videoW: 1280, videoH: 720, fontsize: 48 });
  assert.equal(pages, 1);
  assert.match(ass, /PlayResX: 1280/);
  assert.match(ass, /PlayResY: 720/);
  assert.match(ass, /Style: Cap,DejaVu Sans,56,/); // 48 × 1.164 ≈ 56
  const dialogues = ass.split("\n").filter((l) => l.startsWith("Dialogue:"));
  assert.equal(dialogues.length, 4);
  // کلمه‌ی جاری طلایی (BGR 00D7FF) و بقیه سفید
  assert.match(dialogues[1], /\{\\1c&H00D7FF&\}in\{\\r\}/);
  assert.ok(!dialogues[1].includes("{\\1c&H00D7FF&}Breathe"));
  // زمانِ اولی از ۰ شروع می‌شه و آخری دقیقاً به پایانِ سگمنت می‌رسه
  assert.match(dialogues[0], /Dialogue: 0,0:00:00\.00,/);
  assert.match(dialogues[3], /,0:00:01\.60,Cap,/);
});

test("buildCaptionAss: Dialogueها پشتِ‌سرِ‌هم و بدونِ فاصله/هم‌پوشانی", () => {
  const words = W("Take a slow breath in, and let it go. You are safe here, and nothing needs to be solved right now.".split(" "));
  const { ass } = buildCaptionAss({ words, durationSec: 8, videoW: 1280, videoH: 720, fontsize: 48 });
  const rows = ass.split("\n").filter((l) => l.startsWith("Dialogue:"));
  const toSec = (t) => { const [h, m, s] = t.split(":"); return Number(h) * 3600 + Number(m) * 60 + Number(s); };
  let prevEnd = 0;
  for (const r of rows) {
    const [, start, end] = r.split(",");
    assert.ok(Math.abs(toSec(start) - prevEnd) < 0.011, `${r} gap/overlap vs ${prevEnd}`);
    assert.ok(toSec(end) > toSec(start));
    prevEnd = toSec(end);
  }
  assert.ok(Math.abs(prevEnd - 8) < 0.011, String(prevEnd));
});

test("buildCaptionAss: هر صفحه حداکثر ۲ خط؛ متنِ بلند چند صفحه می‌شه", () => {
  const long = ("word" + " ").repeat(60).trim().split(" ").map((w, i) => w + i);
  const { ass, pages } = buildCaptionAss({ words: W(long, 0, 0.3), durationSec: 18, videoW: 1280, videoH: 720, fontsize: 48 });
  assert.ok(pages >= 3, String(pages));
  for (const row of ass.split("\n").filter((l) => l.startsWith("Dialogue:"))) {
    const text = row.split(",,").pop();
    assert.ok(text.split("\\N").length <= 2, text);
  }
});

test("buildCaptionAss: کاراکترهای خطرناکِ ASS حذف می‌شن و ورودیِ خالی null", () => {
  const { ass } = buildCaptionAss({
    words: W(["a{b}", "c\\N", "d"]), durationSec: 1.2, videoW: 1280, videoH: 720, fontsize: 48,
  });
  const text = ass.split("\n").filter((l) => l.startsWith("Dialogue:")).map((r) => r.split(",,").pop()).join("|");
  assert.ok(!/\{[^\\]/.test(text.replace(/\{\\1c&H00D7FF&\}|\{\\r\}/g, "")), text);
  assert.equal(buildCaptionAss({ words: [], durationSec: 2, videoW: 1280, videoH: 720, fontsize: 48 }), null);
  assert.equal(buildCaptionAss({ words: W(["a"]), durationSec: 0, videoW: 1280, videoH: 720, fontsize: 48 }), null);
});

test("buildCaptionAss: عمودی (۷۲۰×۱۲۸۰، فونت ۴۴) هیچ خطی از عرض بیرون نمی‌زنه", () => {
  const words = W("Notice how your shoulders drop when you stop holding the day so tightly".split(" "));
  const { ass } = buildCaptionAss({ words, durationSec: 6, videoW: 720, videoH: 1280, fontsize: 44 });
  for (const row of ass.split("\n").filter((l) => l.startsWith("Dialogue:"))) {
    const plain = row.split(",,").pop().replace(/\{[^}]*\}/g, "");
    for (const line of plain.split("\\N")) assert.ok(measureTextWidthPx(line, 44) <= 720 * 0.92 + 0.01, line);
  }
  assert.match(ass, /Style: Cap,DejaVu Sans,51,/); // 44 × 1.164 ≈ 51
});

test("buildCaptionAss: حاشیه‌ی پایین — عمودی ۲۲٪ (امنِ UIِ شورت)، افقی ۸٪، env برنده", () => {
  const words = [{ word: "Hello", startSec: 0, endSec: 0.5 }, { word: "there", startSec: 0.5, endSec: 1 }];
  const mv = (o) => {
    const { ass } = buildCaptionAss({ words, durationSec: 1, fontsize: 44, ...o });
    return Number(ass.match(/^Style: Cap,.*$/m)[0].split(",").slice(-2)[0]);
  };
  assert.equal(mv({ videoW: 720, videoH: 1280 }), Math.round(1280 * 0.22));
  assert.equal(mv({ videoW: 1280, videoH: 720 }), Math.round(720 * 0.08));
  process.env.CAPTION_MARGIN_PCT = "30";
  assert.equal(mv({ videoW: 720, videoH: 1280 }), Math.round(1280 * 0.3));
  delete process.env.CAPTION_MARGIN_PCT;
});

console.log(`\n${passed} تست موفق`);
