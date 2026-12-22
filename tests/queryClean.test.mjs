// tests/queryClean.test.mjs — node tests/queryClean.test.mjs (بدونِ node_modules)
import assert from "node:assert/strict";
import { sanitizeQueries, CALM_BACKDROPS } from "../src/lib/script/queryClean.js";
import { resolveCategoryId, DEFAULT_CATEGORY_ID } from "../src/lib/utils/youtubeCategory.js";

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n${e.stack}`); process.exitCode = 1; }
}

test("sanitizeQueries: پرریسک‌ها (پول، تقویم، سال، جام) حذف؛ مفید می‌مونه", () => {
  const out = sanitizeQueries(["hands writing notebook desk", "calendar 2021 pink desk", "cash money bills", "trophy man smiling"]);
  assert.equal(out[0], "hands writing notebook desk");
  assert.equal(out[1], "pink desk"); // calendar و 2021 افتادن
  assert.ok(CALM_BACKDROPS.includes(out[2]));
  assert.equal(out[3], "man smiling");
});

test("sanitizeQueries: حداکثر ۴ کلمه؛ تک‌کلمه یا خالی → پس‌زمینه‌ی آرام، چرخشی", () => {
  const out = sanitizeQueries(["one two three four five six", "bench", "", null, "!!!"]);
  assert.equal(out[0], "one two three four");
  assert.equal(out[1], CALM_BACKDROPS[0]);
  assert.equal(out[2], CALM_BACKDROPS[1]);
  assert.equal(out[3], CALM_BACKDROPS[2]);
  assert.equal(out[4], CALM_BACKDROPS[3]);
  assert.deepEqual(sanitizeQueries(undefined), []);
});

test("resolveCategoryId: پیش‌فرض ۲۷، env معتبر برنده، نامعتبر نادیده", () => {
  assert.equal(DEFAULT_CATEGORY_ID, "27");
  assert.equal(resolveCategoryId({}), "27");
  assert.equal(resolveCategoryId({ YOUTUBE_CATEGORY_ID: " 26 " }), "26");
  assert.equal(resolveCategoryId({ YOUTUBE_CATEGORY_ID: "gaming" }), "27");
  assert.equal(resolveCategoryId({ YOUTUBE_CATEGORY_ID: "12345" }), "27");
});

console.log(`\n${passed} تست موفق`);

test("sanitizeQueries: سیگار/غم/بوسه حذف می‌شن (محتوایِ آرام‌بخش)", () => {
  const out = sanitizeQueries(["man smoking cigarette closeup", "sad woman dark room", "couple kissing silhouette beach"]);
  assert.equal(out[0], "man closeup");
  assert.equal(out[1], "woman room");
  assert.ok(!/kiss|couple|silhouette/.test(out[2]));
});
console.log("sanitizeQueries (safety): موفق");
