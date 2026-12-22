// tests/audioFilter.highpass.test.mjs — node tests/audioFilter.highpass.test.mjs
import assert from "node:assert/strict";
import { buildFinalAudioFilter } from "../src/lib/rendering/audioFilter.js";

// پیش‌فرض‌ها دقیقاً مثلِ قبل (بدونِ highpass)
assert.equal(buildFinalAudioFilter({ hasBgm: false, normalize: true }),
  "[1:a]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100[a]");
assert.equal(buildFinalAudioFilter({ hasBgm: false, normalize: false }), "[1:a]anull[a]");

// بدونِ BGM
assert.equal(buildFinalAudioFilter({ hasBgm: false, normalize: false, highpassHz: 80 }),
  "[1:a]highpass=f=80[a]");
assert.equal(buildFinalAudioFilter({ hasBgm: false, normalize: true, highpassHz: 80, delayMs: 500 }),
  "[1:a]highpass=f=80,adelay=500|500,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100[a]");

// با BGM: highpass فقط رویِ روایت (قبل از amix)
const withBgm = buildFinalAudioFilter({ hasBgm: true, normalize: true, highpassHz: 80, totalDurationSec: 60 });
assert.match(withBgm, /^\[1:a\]highpass=f=80\[narr\];\[2:a\]volume=0\.12/);
assert.match(withBgm, /\[narr\]\[bgm\]amix=inputs=2:duration=first,loudnorm/);
// بدونِ highpass و delay: مسیرِ قدیمی (بدونِ [narr])
const legacy = buildFinalAudioFilter({ hasBgm: true, normalize: true, totalDurationSec: 60 });
assert.ok(!legacy.includes("[narr]"));
assert.ok(legacy.includes("[1:a][bgm]amix"));

console.log("audioFilter.highpass: همه‌ی چک‌ها موفق");

// ---- ۲۰۲۶-۱۲-۲۱: loudnorm دو‌گذره ----
import { buildLoudnormFilter, parseLoudnormStats, resolveTargetLufs } from "../src/lib/rendering/audioFilter.js";

assert.equal(resolveTargetLufs({}), -14);
assert.equal(resolveTargetLufs({ AUDIO_TARGET_LUFS: "-16" }), -16);
assert.equal(resolveTargetLufs({ AUDIO_TARGET_LUFS: "5" }), -14); // خارج از بازه → پیش‌فرض
assert.equal(buildLoudnormFilter({}), "loudnorm=I=-14:TP=-1.5:LRA=11");
assert.equal(buildLoudnormFilter({ print: true }), "loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json");
const m = { I: -23.1, TP: -6.2, LRA: 3.4, thresh: -33.5, offset: 0.4 };
assert.equal(buildLoudnormFilter({ target: -14, measured: m }),
  "loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=-23.1:measured_TP=-6.2:measured_LRA=3.4:measured_thresh=-33.5:offset=0.4:linear=true");

// override در فیلترِ نهایی؛ aresample خودکار اضافه می‌شه
assert.equal(buildFinalAudioFilter({ hasBgm: false, normalize: true, loudnorm: "loudnorm=I=-14" }),
  "[1:a]loudnorm=I=-14,aresample=44100[a]");
assert.match(buildFinalAudioFilter({ hasBgm: true, normalize: true, loudnorm: "loudnorm=I=-14", totalDurationSec: 60 }),
  /amix=inputs=2:duration=first,loudnorm=I=-14,aresample=44100\[a\]$/);

// پارس: stderrِ واقعی ffmpeg (متنِ لاگ + بلوکِ JSON)
const stderr = `[Parsed_loudnorm_0 @ 0x1] \n{\n\t"input_i" : "-23.10",\n\t"input_tp" : "-6.20",\n\t"input_lra" : "3.40",\n\t"input_thresh" : "-33.50",\n\t"output_i" : "-14.5",\n\t"target_offset" : "0.40"\n}\n`;
assert.deepEqual(parseLoudnormStats(stderr), m);
assert.equal(parseLoudnormStats("no json here"), null);
assert.equal(parseLoudnormStats('{"input_i":"-inf","input_tp":"-inf","input_lra":"0","input_thresh":"-70","target_offset":"inf"}'), null);
assert.equal(parseLoudnormStats("{ broken"), null);
console.log("audioFilter.loudnorm2pass: همه‌ی چک‌ها موفق");

import { buildCorrectionFilter } from "../src/lib/rendering/audioFilter.js";
assert.equal(buildCorrectionFilter({ measuredI: -14.8, target: -14 }), null); // در محدوده
assert.equal(buildCorrectionFilter({ measuredI: NaN }), null);
assert.equal(buildCorrectionFilter({ measuredI: -90 }), null);
assert.equal(buildCorrectionFilter({ measuredI: -21.3, target: -14 }), "volume=7.30dB,alimiter=limit=0.84:level=false,aresample=44100");
assert.match(buildCorrectionFilter({ measuredI: -40, target: -14 }), /^volume=15\.00dB/);
console.log("audioFilter.correction: موفق");
