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
