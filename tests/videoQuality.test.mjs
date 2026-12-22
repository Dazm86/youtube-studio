// tests/videoQuality.test.mjs — node tests/videoQuality.test.mjs (بدونِ node_modules)
import assert from "node:assert/strict";
import {
  resolveEncoderSettings,
  buildX264Args,
  resolveEnhanceFlags,
  buildGradeFilter,
  isFilterSafePath,
  composeSegmentGraph,
  buildFeatureTiers,
} from "../src/lib/rendering/videoQuality.js";

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n${e.stack}`); process.exitCode = 1; }
}

test("resolveEncoderSettings: پیش‌فرض = رفتارِ قبلی؛ worker = crf 20 + fast", () => {
  assert.deepEqual(resolveEncoderSettings({}), { crf: null, preset: "veryfast" });
  assert.deepEqual(resolveEncoderSettings({ GITHUB_ACTIONS: "true" }), { crf: 20, preset: "fast" });
  assert.deepEqual(resolveEncoderSettings({ RENDER: "true" }), { crf: null, preset: "veryfast" });
});

test("resolveEncoderSettings: VIDEO_CRF/VIDEO_PRESET برنده‌ن، نامعتبر نادیده", () => {
  assert.deepEqual(resolveEncoderSettings({ VIDEO_CRF: "18", VIDEO_PRESET: "medium" }), { crf: 18, preset: "medium" });
  assert.deepEqual(resolveEncoderSettings({ GITHUB_ACTIONS: "true", VIDEO_CRF: "abc", VIDEO_PRESET: "x" }), { crf: 20, preset: "fast" });
  assert.equal(resolveEncoderSettings({ VIDEO_CRF: "5" }).crf, null); // خارج از ۱۴..۳۲
  assert.equal(resolveEncoderSettings({ VIDEO_CRF: "40" }).crf, null);
  assert.equal(resolveEncoderSettings({ VIDEO_CRF: "" }).crf, null);
});

test("buildX264Args: -crf فقط وقتی تنظیم شده", () => {
  assert.deepEqual(buildX264Args({ crf: null, preset: "veryfast" }),
    ["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"]); // دقیقاً آرگومان‌هایِ قبلی
  assert.deepEqual(buildX264Args({ crf: 20, preset: "fast" }),
    ["-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p"]);
});

test("resolveEnhanceFlags: پیش‌فرض روشن؛ کلیدهایِ خاموش‌کردن", () => {
  assert.deepEqual(resolveEnhanceFlags({}), { ass: true, grade: true, xfadeSec: 0.35 });
  assert.deepEqual(resolveEnhanceFlags({ VIDEO_ENHANCE: "off" }), { ass: false, grade: false, xfadeSec: 0 });
  assert.equal(resolveEnhanceFlags({ VIDEO_GRADE: "off" }).grade, false);
  assert.equal(resolveEnhanceFlags({ VIDEO_CAPTIONS: "legacy" }).ass, false);
  assert.equal(resolveEnhanceFlags({ VIDEO_CROSSFADE_SEC: "0" }).xfadeSec, 0);
  assert.equal(resolveEnhanceFlags({ VIDEO_CROSSFADE_SEC: "0.5" }).xfadeSec, 0.5);
  assert.equal(resolveEnhanceFlags({ VIDEO_CROSSFADE_SEC: "9" }).xfadeSec, 1); // سقف
  assert.equal(resolveEnhanceFlags({ VIDEO_CROSSFADE_SEC: "x" }).xfadeSec, 0.35);
});

test("isFilterSafePath: مسیرِ معمولی بله، کاراکترِ خاصِ filtergraph خیر", () => {
  assert.equal(isFilterSafePath("/tmp/render-abc123"), true);
  assert.equal(isFilterSafePath("/opt/render/project/src/public/fonts"), true);
  for (const bad of ["/tmp/a:b", "/tmp/a'b", "/tmp/a,b", "/tmp/a[1]", "/tmp/../x", "C:\\x", "", null]) {
    assert.equal(isFilterSafePath(bad), false, String(bad));
  }
});

const BASE = "[0:v]scale=1280:720[v0]";
const cap = (inl) => `[${inl}]drawtext=text=x[v1]`;

test("composeSegmentGraph: فقط پایه + زیرنویس = گرافِ قدیمی", () => {
  const g = composeSegmentGraph({ baseFilter: BASE, captionFn: cap });
  assert.equal(g.filter, `${BASE};[v0]drawtext=text=x[v1]`);
  assert.equal(g.videoLabel, "v1");
  assert.equal(g.snapLabel, null);
});

test("composeSegmentGraph: گرید → اسنپ‌شات → کراس‌فید → زیرنویس → مایا، برچسب‌ها درست وصل", () => {
  const g = composeSegmentGraph({
    baseFilter: BASE,
    gradeFilter: buildGradeFilter(),
    snapshot: { threshold: 3.7 },
    crossfade: { inputIndex: 5, sec: 0.35 },
    captionFn: cap,
    mayaFilter: "[v1][m]overlay=0:0[v2]",
  });
  const f = g.filter;
  assert.match(f, /\[v0\]eq=contrast=1\.05:saturation=0\.93:gamma=0\.98,curves=all='0\/0 0\.6\/0\.6 1\/0\.88'\[vg\]/);
  assert.match(f, /\[vg\]split=2\[bgmain\]\[bgsnap\]/);
  assert.match(f, /\[bgsnap\]select='gte\(t,3\.700\)'\[snap\]/);
  assert.match(f, /\[5:v\]format=yuva420p,fade=t=out:st=0:d=0\.350:alpha=1\[xprev\]/);
  assert.match(f, /\[bgmain\]\[xprev\]overlay=0:0:eof_action=pass\[vx\]/);
  assert.match(f, /\[vx\]drawtext/);
  assert.equal(g.videoLabel, "v2");
  assert.equal(g.snapLabel, "snap");
  // هر برچسبِ خروجی دقیقاً یک‌بار مصرف می‌شه (به‌جز خروجی‌هایِ نهایی)
  const outs = [...f.matchAll(/\[(\w+)\](?=[;]|$)/g)].map((m) => m[1]);
  const finals = new Set(["v2", "snap"]);
  for (const label of new Set(outs)) {
    if (finals.has(label)) continue;
    const uses = [...f.matchAll(new RegExp(`\\[${label}\\]`, "g"))].length;
    assert.equal(uses, 2, `${label} باید یک‌بار تولید و یک‌بار مصرف بشه`);
  }
});

test("composeSegmentGraph: threshold منفی صفر می‌شه", () => {
  const g = composeSegmentGraph({ baseFilter: BASE, snapshot: { threshold: -0.1 }, captionFn: cap });
  assert.match(g.filter, /select='gte\(t,0\.000\)'/);
});

test("buildFeatureTiers: همه روشن → اول کامل، آخر هیچ‌کدوم؛ ass اولین قربانی", () => {
  const t = buildFeatureTiers({ ass: true, grade: true, xfade: true });
  assert.equal(t.length, 8);
  assert.deepEqual(t[0], { ass: true, xfade: true, grade: true });
  assert.deepEqual(t[1], { ass: false, xfade: true, grade: true }); // ass حذف
  assert.deepEqual(t[2], { ass: true, xfade: false, grade: true }); // بعد xfade
  assert.deepEqual(t[3], { ass: true, xfade: true, grade: false });
  assert.deepEqual(t[t.length - 1], { ass: false, xfade: false, grade: false });
  // تعدادِ قابلیت‌ها نزولیه
  const counts = t.map((x) => Object.values(x).filter(Boolean).length);
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
});

test("buildFeatureTiers: فقط قابلیت‌هایِ روشن جابه‌جا می‌شن؛ همه خاموش = یک پله", () => {
  assert.equal(buildFeatureTiers({ ass: false, grade: false, xfade: false }).length, 1);
  const t = buildFeatureTiers({ ass: false, grade: true, xfade: false });
  assert.deepEqual(t, [
    { ass: false, xfade: false, grade: true },
    { ass: false, xfade: false, grade: false },
  ]);
});

console.log(`\n${passed} تست موفق`);
