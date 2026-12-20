// tests/kokoro.test.mjs
//
// بدونِ npm install اجرا می‌شه: node tests/kokoro.test.mjs
// خودِ kokoro-js/مدل اینجا لود نمی‌شه — یک مدلِ جعلی (موج سینوسی) از طریقِ
// opts.loadModule تزریق می‌شه تا کلِ مسیرِ ما (voice، تکه‌تکه، انکود، dispose،
// صف، خطاها) تست بشه. تستِ انکودِ mp3 به ffmpegِ سیستمی نیاز داره؛ اگه نبود
// ردش می‌کنه.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  looksLikeKokoroVoice,
  isMostlyLatinText,
  kokoroSkipReason,
  float32ToPcm16,
  pcm16ToWav,
  synthesizeKokoro,
  checkKokoroAvailable,
  KOKORO_CALM_VOICE,
  resolveDtype,
  resolveGenTimeoutMs,
  findSpeechBounds,
  trimAndTime,
} from "../src/lib/providers/kokoro.js";

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}\n${err.stack}`);
    process.exitCode = 1;
  }
}

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

// ---- مدلِ جعلی ----
function sine(seconds, rate = 24000, freq = 220) {
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = 0.4 * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

function fakeKokoro({ sentences = [1, 1], failLoad = false, spy = {} } = {}) {
  spy.disposed = 0;
  spy.loads = 0;
  spy.active = 0;
  spy.maxActive = 0;
  spy.voices = [];
  spy.dtypes = [];
  return async () => ({
    KokoroTTS: {
      async from_pretrained(modelId, opts) {
        spy.loads++;
        spy.modelId = modelId;
        spy.dtypes.push(opts.dtype);
        spy.device = opts.device;
        if (failLoad) throw new Error("fetch failed");
        return {
          model: { dispose: async () => void spy.disposed++ },
          async *stream(text, { voice }) {
            spy.active++;
            spy.maxActive = Math.max(spy.maxActive, spy.active);
            spy.voices.push(voice);
            spy.lastText = text;
            try {
              for (const secs of sentences) {
                await new Promise((r) => setTimeout(r, 5));
                yield { text: "s", phonemes: "s", audio: { audio: sine(secs), sampling_rate: 24000 } };
              }
            } finally {
              spy.active--;
            }
          },
        };
      },
    },
  });
}

const OK_ENV = {}; // نه RENDER، نه KOKORO_DISABLED

console.log("kokoro.test.mjs");

await test("looksLikeKokoroVoice: فقط اسمِ صدایِ Kokoro", () => {
  for (const v of ["af_heart", "af_bella", "am_michael", "bf_emma", "bm_george"]) {
    assert.equal(looksLikeKokoroVoice(v), true, v);
  }
  for (const v of ["en-US-AriaNeural", "alloy", "JBFqnCBsd6RMkjVDRZzb", "af_", "xx_heart", "", undefined, null, 5]) {
    assert.equal(looksLikeKokoroVoice(v), false, String(v));
  }
});

await test("isMostlyLatinText: انگلیسی بله، فارسی/عربی/چینی خیر", () => {
  assert.equal(isMostlyLatinText("Take a slow breath in, and let it go."), true);
  assert.equal(isMostlyLatinText("Café déjà vu — naïve résumé."), true); // لاتینِ اکسان‌دار
  assert.equal(isMostlyLatinText("یک نفس عمیق بکش و رها کن"), false);
  assert.equal(isMostlyLatinText("深呼吸，然后慢慢放松"), false);
  assert.equal(isMostlyLatinText("Breathe in. نفس بکش و بعد رها کن و آرام باش"), false);
  assert.equal(isMostlyLatinText("123 ... !!!"), true); // حرفی نیست، رد نمی‌کنیم
});

await test("kokoroSkipReason: Render و flagها", () => {
  assert.equal(kokoroSkipReason({}), null);
  assert.match(kokoroSkipReason({ KOKORO_DISABLED: "1" }), /KOKORO_DISABLED/);
  assert.match(kokoroSkipReason({ RENDER: "true" }), /Render/);
  assert.equal(kokoroSkipReason({ RENDER: "true", KOKORO_ALLOW_ON_RENDER: "1" }), null);
  assert.equal(kokoroSkipReason({ RENDER: "true", KOKORO_ALLOW_ON_RENDER: "true" }), null);
  assert.equal(kokoroSkipReason({ KOKORO_DISABLED: "0" }), null);
});

await test("float32ToPcm16: محدوده، clamp و NaN", () => {
  const pcm = float32ToPcm16(new Float32Array([0, 1, -1, 2, -2, NaN, 0.5]));
  const read = (i) => pcm.readInt16LE(i * 2);
  assert.equal(pcm.length, 14);
  assert.equal(read(0), 0);
  assert.equal(read(1), 32767);
  assert.equal(read(2), -32768);
  assert.equal(read(3), 32767); // clamp
  assert.equal(read(4), -32768); // clamp
  assert.equal(read(5), 0); // NaN
  assert.equal(read(6), 16384);
});

await test("pcm16ToWav: هدرِ استانداردِ ۴۴ بایتی", () => {
  const pcm = Buffer.alloc(48000 * 2); // یک ثانیه‌ی ۴۸kHz
  const wav = pcm16ToWav(pcm, 48000);
  assert.equal(wav.length, 44 + pcm.length);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(4), 36 + pcm.length);
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.toString("ascii", 12, 16), "fmt ");
  assert.equal(wav.readUInt16LE(20), 1); // PCM
  assert.equal(wav.readUInt16LE(22), 1); // مونو
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt32LE(28), 96000);
  assert.equal(wav.toString("ascii", 36, 40), "data");
  assert.equal(wav.readUInt32LE(40), pcm.length);
});

await test("synthesizeKokoro: صدا/مدل/dtype درست رد می‌شه و مدل dispose می‌شه", async () => {
  const spy = {};
  const res = await synthesizeKokoro(
    { text: "Breathe in. Breathe out.", voice: "af_bella" },
    { loadModule: fakeKokoro({ spy }), env: OK_ENV, ffmpegPath: "/nonexistent/ffmpeg" }
  );
  assert.deepEqual(spy.voices, ["af_bella"]);
  assert.equal(spy.modelId, "onnx-community/Kokoro-82M-v1.0-ONNX");
  assert.equal(spy.device, "cpu");
  assert.deepEqual(spy.dtypes, ["q8"]);
  assert.equal(spy.disposed, 1);
  assert.equal(spy.lastText, "Breathe in. Breathe out.");
  assert.ok(Buffer.isBuffer(res.buffer) && res.buffer.length > 0);
});

await test("synthesizeKokoro: ffmpeg در دسترس نیست -> WAVِ سالم با مدتِ درست (۲ ثانیه)", async () => {
  const res = await synthesizeKokoro(
    { text: "One. Two.", voice: "af_heart" },
    { loadModule: fakeKokoro({ sentences: [1, 1] }), env: OK_ENV, ffmpegPath: "/nonexistent/ffmpeg" }
  );
  assert.equal(res.mimeType, "audio/wav");
  assert.equal(res.buffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(res.buffer.readUInt32LE(40), 2 * 24000 * 2); // دو ثانیه، ۱۶ بیت
  assert.equal(res.buffer.readUInt32LE(24), 24000);
});

if (hasFfmpeg) {
  await test("synthesizeKokoro: خروجی mp3 معتبره و مدتش ~۳ ثانیه‌ست", async () => {
    const res = await synthesizeKokoro(
      { text: "One. Two. Three.", voice: "af_heart" },
      { loadModule: fakeKokoro({ sentences: [1, 1, 1] }), env: OK_ENV, ffmpegPath: "ffmpeg" }
    );
    assert.equal(res.mimeType, "audio/mpeg");
    // از فایل probe می‌کنیم نه pipe — روی pipe مدت‌زمان همیشه N/A ـه. مدتِ
    // درست از روی فایل یعنی هدرِ Xing هم درست نوشته شده.
    const tmp = path.join(os.tmpdir(), `kokoro-test-${process.pid}-${Date.now()}.mp3`);
    fs.writeFileSync(tmp, res.buffer);
    let probe;
    try {
      probe = spawnSync("ffmpeg", ["-hide_banner", "-i", tmp, "-f", "null", "-"], { encoding: "utf8" });
    } finally {
      fs.unlinkSync(tmp);
    }
    const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe.stderr);
    assert.ok(m, "ffmpeg نتونست مدت رو بخونه: " + probe.stderr.slice(-300));
    const secs = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    assert.ok(Math.abs(secs - 3) < 0.25, `مدت ${secs}`);
    assert.match(probe.stderr, /Audio: mp3.*24000 Hz, mono/);
  });
} else {
  console.log("  --  (ffmpeg نیست؛ تستِ انکودِ mp3 ردّ شد)");
}

await test("synthesizeKokoro: صدایِ نامعتبر (مالِ provider دیگه) به صدایِ پیش‌فرض می‌افته", async () => {
  const spy = {};
  await synthesizeKokoro(
    { text: "Hello there.", voice: "en-US-AriaNeural" },
    { loadModule: fakeKokoro({ spy }), env: OK_ENV, ffmpegPath: "/nonexistent/ffmpeg" }
  );
  assert.deepEqual(spy.voices, [KOKORO_CALM_VOICE]);
});

await test("synthesizeKokoro: KOKORO_DTYPE معتبر اعمال می‌شه، نامعتبر نادیده", async () => {
  const spy = {};
  const opts = (env) => ({ loadModule: fakeKokoro({ spy }), env, ffmpegPath: "/nonexistent/ffmpeg" });
  await synthesizeKokoro({ text: "Hi there." }, opts({ KOKORO_DTYPE: "fp32" }));
  assert.deepEqual(spy.dtypes, ["fp32"]);
  await synthesizeKokoro({ text: "Hi there." }, opts({ KOKORO_DTYPE: "bogus" }));
  assert.deepEqual(spy.dtypes, ["q8"]);
});

await test("synthesizeKokoro: متنِ فارسی، خالی و حالتِ Render رد می‌شن (بدونِ لودِ مدل)", async () => {
  const spy = {};
  const loadModule = fakeKokoro({ spy });
  await assert.rejects(
    synthesizeKokoro({ text: "سلام دنیا، نفس عمیق بکش" }, { loadModule, env: OK_ENV }),
    /فقط انگلیسی/
  );
  await assert.rejects(synthesizeKokoro({ text: "   " }, { loadModule, env: OK_ENV }), /متنی/);
  await assert.rejects(
    synthesizeKokoro({ text: "Hello there." }, { loadModule, env: { RENDER: "true" } }),
    /Render/
  );
  assert.equal(spy.loads, 0);
});

await test("synthesizeKokoro: شکستِ لود -> خطا + تلاشِ بعدی گیر نمی‌کنه", async () => {
  await assert.rejects(
    synthesizeKokoro({ text: "Hello there." }, { loadModule: fakeKokoro({ failLoad: true }), env: OK_ENV }),
    /fetch failed/
  );
  const res = await synthesizeKokoro(
    { text: "Hello there." },
    { loadModule: fakeKokoro(), env: OK_ENV, ffmpegPath: "/nonexistent/ffmpeg" }
  );
  assert.ok(res.buffer.length > 0);
});

await test("synthesizeKokoro: خروجیِ خالی از مدل -> خطا، و باز هم dispose می‌شه", async () => {
  const spy = {};
  await assert.rejects(
    synthesizeKokoro({ text: "Hello there." }, { loadModule: fakeKokoro({ sentences: [], spy }), env: OK_ENV }),
    /هیچ صدایی/
  );
  assert.equal(spy.disposed, 1);
});

await test("synthesizeKokoro: خروجیِ ناشناخته از مدل -> خطایِ واضح، و dispose", async () => {
  const spy = { disposed: 0 };
  const loadModule = async () => ({
    KokoroTTS: {
      async from_pretrained() {
        return {
          model: { dispose: async () => void spy.disposed++ },
          async *stream() {
            yield { audio: { weird: true } };
          },
        };
      },
    },
  });
  await assert.rejects(synthesizeKokoro({ text: "Hello there." }, { loadModule, env: OK_ENV }), /ناشناخته/);
  assert.equal(spy.disposed, 1);
});

await test("synthesizeKokoro: تماس‌هایِ همزمان پشتِ سرِ هم اجرا می‌شن (حداکثر یک مدلِ زنده)", async () => {
  const spy = {};
  const loadModule = fakeKokoro({ sentences: [0.2, 0.2], spy });
  const opts = { loadModule, env: OK_ENV, ffmpegPath: "/nonexistent/ffmpeg" };
  await Promise.all([
    synthesizeKokoro({ text: "First one." }, opts),
    synthesizeKokoro({ text: "Second one." }, opts),
    synthesizeKokoro({ text: "Third one." }, opts),
  ]);
  assert.equal(spy.maxActive, 1);
  assert.equal(spy.loads, 3);
  assert.equal(spy.disposed, 3);
});

await test("checkKokoroAvailable: نصب‌نبودن، Render و حالتِ سالم", async () => {
  const missing = async () => {
    const e = new Error("پکیج kokoro-js نصب نیست — npm install kokoro-js");
    e.code = "ERR_MODULE_NOT_FOUND";
    throw e;
  };
  const r1 = await checkKokoroAvailable({ loadModule: missing, env: OK_ENV });
  assert.equal(r1.ok, false);
  assert.match(r1.message, /kokoro-js/);
  const r2 = await checkKokoroAvailable({ loadModule: fakeKokoro(), env: { RENDER: "true" } });
  assert.equal(r2.ok, false);
  assert.match(r2.message, /Render/);
  const r3 = await checkKokoroAvailable({ loadModule: fakeKokoro(), env: OK_ENV });
  assert.equal(r3.ok, true);
});

// ---- ۲۰۲۶-۱۲-۱۹: زمان‌بندی، تریمِ سکوت، dtype روی worker ----

function pcmOf(parts, rate = 24000) {
  // parts: [[ثانیه، دامنه]] — دامنه ۰ = سکوت
  const bufs = parts.map(([sec, amp]) => {
    const n = Math.round(sec * rate);
    const b = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin(i / 7)), i * 2);
    return b;
  });
  return Buffer.concat(bufs);
}

await test("resolveDtype: پیش‌فرض همه‌جا (حتی GitHub Actions) q8 و KOKORO_DTYPE برنده‌ست", () => {
  assert.equal(resolveDtype({}), "q8");
  assert.equal(resolveDtype({ GITHUB_ACTIONS: "true" }), "q8");
  assert.equal(resolveDtype({ GITHUB_ACTIONS: "true", KOKORO_DTYPE: "q8" }), "q8");
  assert.equal(resolveDtype({ KOKORO_DTYPE: "fp16" }), "fp16");
  assert.equal(resolveDtype({ GITHUB_ACTIONS: "true", KOKORO_DTYPE: "bogus" }), "q8");
  assert.equal(resolveDtype({ GITHUB_ACTIONS: "true", KOKORO_DTYPE: "fp32" }), "fp32");
});

await test("findSpeechBounds: اولین/آخرین نمونه‌ی صدادار؛ سکوتِ کامل null", () => {
  const pcm = pcmOf([[0.5, 0], [0.25, 8000], [0.5, 0]]);
  const b = findSpeechBounds(pcm);
  assert.ok(Math.abs(b.first / 24000 - 0.5) < 0.01, String(b.first));
  assert.ok(Math.abs((b.last + 1) / 24000 - 0.75) < 0.01, String(b.last));
  assert.equal(findSpeechBounds(pcmOf([[0.3, 0]])), null);
});

await test("trimAndTime: سکوتِ اول/آخر بریده می‌شه، مکثِ بینِ جمله‌ها می‌مونه، زمان‌ها دقیقن", () => {
  const rate = 24000;
  const chunks = [
    { text: "Hello there.", pcm: pcmOf([[0.4, 0], [1.0, 8000], [0.3, 0]]) },
    { text: "Breathe in.", pcm: pcmOf([[0.2, 0], [0.5, 8000], [0.6, 0]]) },
  ];
  const { pcm, timings } = trimAndTime(chunks, rate);
  // سرِ اول: ۰.۴ → ۰.۰۴ (۰.۳۶ بریده)؛ ته: ۰.۶ → ۰.۱۲ (۰.۴۸ بریده)
  const total = pcm.length / 2 / rate;
  assert.ok(Math.abs(total - (0.4 + 1.0 + 0.3 + 0.2 + 0.5 + 0.6 - 0.36 - 0.48)) < 0.01, String(total));
  assert.equal(timings.length, 2);
  assert.ok(Math.abs(timings[0].startSec - 0.04) < 0.01);
  assert.ok(Math.abs(timings[0].endSec - 1.04) < 0.01);
  // جمله‌ی دوم: بعد از ۰.۳ سکوتِ ته‌ی جمله‌ی اول + ۰.۲ سکوتِ سرِ جمله‌ی دوم
  assert.ok(Math.abs(timings[1].startSec - (1.04 + 0.3 + 0.2)) < 0.01, String(timings[1].startSec));
  assert.ok(Math.abs(timings[1].endSec - (1.04 + 0.5 + 0.5)) < 0.01, String(timings[1].endSec));
  assert.ok(timings[1].endSec <= total);
  assert.equal(timings[0].text, "Hello there.");
});

await test("trimAndTime: تکه‌ی بی‌صدا نه تایمینگ می‌گیره نه زمان رو به‌هم می‌زنه", () => {
  const rate = 24000;
  const chunks = [
    { text: "a", pcm: pcmOf([[0.5, 8000]]) },
    { text: "...", pcm: pcmOf([[0.3, 0]]) },
    { text: "b", pcm: pcmOf([[0.5, 8000]]) },
  ];
  const { timings } = trimAndTime(chunks, rate);
  assert.deepEqual(timings.map((t) => t.text), ["a", "b"]);
  assert.ok(Math.abs(timings[1].startSec - 0.8) < 0.01);
});

await test("synthesizeKokoro: timings با متنِ جمله‌ها برمی‌گرده", async () => {
  const loadModule = async () => ({
    KokoroTTS: {
      async from_pretrained() {
        return {
          model: { dispose: async () => {} },
          async *stream() {
            yield { text: "One two.", audio: { audio: sine(1), sampling_rate: 24000 } };
            yield { text: "Three four five.", audio: { audio: sine(2), sampling_rate: 24000 } };
          },
        };
      },
    },
  });
  const r = await synthesizeKokoro({ text: "One two. Three four five." }, { loadModule, env: OK_ENV, ffmpegPath: "/nonexistent/ffmpeg" });
  assert.equal(r.timings.length, 2);
  assert.equal(r.timings[0].text, "One two.");
  assert.ok(r.timings[0].endSec <= r.timings[1].startSec);
  assert.ok(Math.abs(r.timings[1].endSec - 3) < 0.15, String(r.timings[1].endSec));
});

await test("resolveGenTimeoutMs: پیش‌فرض ۸ دقیقه، env برنده، کمتر از ۳۰ ثانیه نادیده", () => {
  assert.equal(resolveGenTimeoutMs({}), 8 * 60 * 1000);
  assert.equal(resolveGenTimeoutMs({ KOKORO_GEN_TIMEOUT_SEC: "120" }), 120000);
  assert.equal(resolveGenTimeoutMs({ KOKORO_GEN_TIMEOUT_SEC: "5" }), 8 * 60 * 1000);
});

await test("synthesizeKokoro: تولیدِ گیرکرده/کند بعد از سقف خطا می‌ده (تا router بره سراغِ fallback)", async () => {
  const mod = async () => ({
    KokoroTTS: {
      async from_pretrained() {
        return {
          model: { dispose: async () => {} },
          async *stream() {
            await new Promise(() => {}); // هیچ‌وقت چیزی نمی‌ده
            yield null;
          },
        };
      },
    },
  });
  const t0 = Date.now();
  await assert.rejects(
    synthesizeKokoro({ text: "Hello there." }, { loadModule: mod, env: { ...OK_ENV, KOKORO_GEN_TIMEOUT_SEC: "30" }, ffmpegPath: "/nonexistent/ffmpeg", _genTimeoutMs: 150 }),
    /timeout/
  );
  assert.ok(Date.now() - t0 < 5000);
});

console.log(`\n${passed} تست موفق${process.exitCode ? " — ولی بعضی‌ها FAIL شدن" : ""}`);
