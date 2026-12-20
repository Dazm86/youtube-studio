// src/lib/providers/kokoro.js
//
// ۲۰۲۶-۱۲-۱۹ — Kokoro-82M (مدل متن‌به‌گفتارِ متن‌باز، ۸۲ میلیون پارامتر) به‌عنوان
// موتورِ صدا. با پکیج `kokoro-js` (ONNX + onnxruntime-node) *داخلِ همون پروسه*
// اجرا می‌شه: نه کلید می‌خواد، نه سرویسِ بیرونی، و نه وابسته به IP-blockِ
// مایکروسافت می‌مونه (مشکلِ تکراریِ msedge-tts روی GitHub Actions).
//
// محدودیت‌های واقعی — دلیلِ این‌که این فایل این‌قدر محتاطه:
//  • فقط انگلیسی (آمریکایی/بریتانیایی). فارسی/عربی/... رو نمی‌خونه؛ متنِ
//    غیرلاتین عمداً reject می‌شه تا روتر بره سراغِ provider بعدی (msedge-tts).
//  • رم: مدل + onnxruntime چند صد مگابایت می‌خوره. Render free (512MB) این رو
//    تحمل نمی‌کنه و OOM کلِ سایت رو می‌کشه، نه فقط همین تماس — پس روی Render
//    پیش‌فرض غیرفعاله (KOKORO_ALLOW_ON_RENDER=1 برای override). روی worker
//    (GitHub Actions، چند گیگ رم) مشکلی نیست.
//  • مدلِ q8 حدود ۹۲MB ـه؛ اولین بار از HuggingFace دانلود می‌شه (تو cache
//    دیسکِ transformers.js می‌مونه). دانلودِ گیرکرده با تایم‌اوت رها می‌شه.
//  • مدل بعد از *هر* تماس dispose می‌شه: رم قبل از رندرِ FFmpeg آزاد می‌شه، و
//    onnxruntime-node با session زنده ممکنه موقعِ process.exit() کرش کنه
//    (worker آخرِ کار process.exit صدا می‌زنه).
//
// خروجی همیشه MP3 مونوئه (۲۴kHz، مثلِ خروجیِ msedge-tts) چون
// trimSilenceFromAudio با `-c copy` تو کانتینر mp3 می‌نویسه؛ اگه انکودِ mp3
// (libmp3lame) شکست بخوره WAV برمی‌گرده — کارِ pipeline رو متوقف نمی‌کنه، فقط
// تریمِ سکوت اون ویدیو بی‌اثر می‌شه.

import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
const VALID_DTYPES = new Set(["fp32", "fp16", "q8", "q4", "q4f16"]);
const DEFAULT_DTYPE = "q8";
const DEFAULT_SAMPLE_RATE = 24000;
const LOAD_TIMEOUT_MS = 3 * 60 * 1000;
// ۲۰۲۶-۱۲-۲۰ — سقفِ زمانِ «تولیدِ صدا». قبلاً هیچ سقفی نبود و روی worker (CPUی
// ضعیفِ GitHub Actions + مدلِ fp32) تولید ۲۵ دقیقه طول کشید و کلِ pipeline کشته شد.
// حالا بعد از این مدت Kokoro کنار می‌ره و router می‌ره سراغِ msedge-tts.
// KOKORO_GEN_TIMEOUT_SEC برنده‌ست (حداقل ۳۰ ثانیه).
const DEFAULT_GEN_TIMEOUT_SEC = 8 * 60;
export function resolveGenTimeoutMs(env = process.env) {
  const n = Number(env.KOKORO_GEN_TIMEOUT_SEC);
  return (Number.isFinite(n) && n >= 30 ? n : DEFAULT_GEN_TIMEOUT_SEC) * 1000;
}
const MP3_BITRATE = "96k";
const MP3_ENCODE_TIMEOUT_MS = 2 * 60 * 1000;

// پیش‌فرضِ صدا بر اساسِ حال‌وهوای متن — همون منطقِ دو‌صدایِ msedgeTts (Jenny
// آروم / Aria پرانرژی)، فقط با صدایِ Kokoro. تصمیمِ انتخاب تو registry.js
// گرفته می‌شه (چون pickMayaPose اونجا import شده)؛ این‌جا فقط ثابت‌ها.
export const KOKORO_CALM_VOICE = "af_heart";
export const KOKORO_ENERGETIC_VOICE = "af_bella";

function isTruthyFlag(value) {
  return /^(1|true|yes|on)$/i.test(String(value || "").trim());
}

// اسمِ صدایِ Kokoro همیشه «<زبان><جنسیت>_<اسم>» ـه: af_heart، bm_george، ...
// فقط a (آمریکایی) و b (بریتانیایی) رو kokoro-js پشتیبانی می‌کنه. هر چیزِ دیگه
// (مثلاً en-US-AriaNeural که برایِ msedge-tts فرستاده شده) یعنی «این صدا مالِ
// provider دیگه‌ست» و نادیده گرفته می‌شه، نه این‌که provider شکست بخوره.
export function looksLikeKokoroVoice(voice) {
  return typeof voice === "string" && /^[ab][fm]_[a-z]+$/.test(voice);
}

// Kokoro فقط انگلیسی می‌خونه. اگه بیشترِ *حروفِ* متن لاتین نباشه (فارسی،
// عربی، چینی، سیریلیک...) خروجیش بی‌معنی می‌شه — بهتره زود رد کنیم.
export function isMostlyLatinText(text, minRatio = 0.7) {
  const letters = String(text || "").match(/\p{L}/gu) || [];
  if (letters.length === 0) return true;
  let latin = 0;
  for (const ch of letters) if (/\p{Script=Latin}/u.test(ch)) latin++;
  return latin / letters.length >= minRatio;
}

// null یعنی «مجازه». غیر از null یک پیامِ فارسیِ قابل‌نمایش برایِ کاربره.
export function kokoroSkipReason(env = process.env) {
  if (isTruthyFlag(env.KOKORO_DISABLED)) {
    return "Kokoro با KOKORO_DISABLED غیرفعال شده";
  }
  // Render همیشه RENDER=true ست می‌کنه. worker (GitHub Actions) این رو نداره.
  if (env.RENDER === "true" && !isTruthyFlag(env.KOKORO_ALLOW_ON_RENDER)) {
    return "Kokoro روی سرورِ وبِ Render اجرا نمی‌شه (رمِ ۵۱۲ مگابایتی کافی نیست) — فقط روی worker. برایِ اجبار: KOKORO_ALLOW_ON_RENDER=1";
  }
  return null;
}

// ۲۰۲۶-۱۲-۲۰ — پیش‌فرض همه‌جا q8 ـه. قبلاً روی GitHub Actions پیش‌فرض fp32 بود،
// ولی fp32 روی CPUی ۲ هسته‌ایِ runner چند برابر کندتره و یک اسکریپتِ ۸ دقیقه‌ای
// تولیدِ صدا رو تا سقفِ ۲۵ دقیقه‌ی pipeline کش داد. اگه کیفیتِ بیشتر خواستی
// KOKORO_DTYPE=fp32 رو صریح بذار (و KOKORO_GEN_TIMEOUT_SEC رو هم بالا ببر).
export function resolveDtype(env = process.env) {
  const wanted = String(env.KOKORO_DTYPE || "").trim().toLowerCase();
  return VALID_DTYPES.has(wanted) ? wanted : DEFAULT_DTYPE;
}

// import با اسمِ متغیر + کامنتِ ignore تا bundlerِ Next (Turbopack/webpack)
// هیچ‌وقت سعی نکنه onnxruntime-node (باینریِ native) رو بسته‌بندی کنه — این
// ماژول فقط وقتِ اجرا، از node_modules، لود می‌شه. اگه نصب نباشه، یک خطای
// واضح می‌ده و روتر می‌ره سراغِ provider بعدی (build هیچ‌وقت نمی‌شکنه).
const KOKORO_PACKAGE = "kokoro-js";

async function importKokoro() {
  try {
    return await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ KOKORO_PACKAGE);
  } catch (err) {
    const missing =
      err?.code === "ERR_MODULE_NOT_FOUND" ||
      err?.code === "MODULE_NOT_FOUND" ||
      /Cannot find (package|module)/i.test(err?.message || "");
    if (missing) {
      throw new Error("پکیج kokoro-js نصب نیست — تو پوشه‌ی پروژه اجرا کن: npm install kokoro-js");
    }
    throw err;
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label}: timeout بعد از ${Math.round(ms / 1000)} ثانیه`)),
      ms
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function disposeModel(tts) {
  try {
    await tts?.model?.dispose?.();
  } catch (err) {
    console.warn("kokoro: dispose مدل شکست خورد (نادیده گرفته می‌شه):", err?.message);
  }
}

// ---------- انکودینگ ----------

// Float32 [-1..1] -> PCM 16-bit little-endian
export function float32ToPcm16(samples) {
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    let s = Number(samples[i]);
    if (Number.isNaN(s)) s = 0;
    s = Math.max(-1, Math.min(1, s));
    out.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), i * 2);
  }
  return out;
}

// PCM 16-bit مونو -> فایلِ WAV کامل (هدرِ ۴۴ بایتی + داده)
export function pcm16ToWav(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // اندازه‌ی بلاکِ fmt
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // مونو
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function resolveFfmpegPath() {
  try {
    const mod = await import("@ffmpeg-installer/ffmpeg");
    const installer = mod.default || mod;
    if (installer?.path) return installer.path;
  } catch {
    // تو تست/CI بدونِ node_modules: ffmpeg سیستمی
  }
  return "ffmpeg";
}

// عمداً خروجی رو تو یک فایلِ موقت می‌نویسیم، نه pipe:1 — muxer ی mp3 برایِ
// نوشتنِ هدرِ Xing (مدت‌زمانِ درست) باید بتونه به ابتدای فایل برگرده، که روی
// pipe ممکن نیست.
async function encodeMp3(pcm, sampleRate, ffmpegPath) {
  const tmpOut = path.join(
    os.tmpdir(),
    `kokoro-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`
  );
  try {
    await new Promise((resolve, reject) => {
      const proc = spawn(
        ffmpegPath,
        [
          "-y", "-hide_banner", "-loglevel", "error",
          "-f", "s16le", "-ar", String(sampleRate), "-ac", "1", "-i", "pipe:0",
          "-codec:a", "libmp3lame", "-b:a", MP3_BITRATE,
          tmpOut,
        ],
        { stdio: ["pipe", "ignore", "pipe"] }
      );
      const stderr = [];
      const killTimer = setTimeout(() => proc.kill("SIGKILL"), MP3_ENCODE_TIMEOUT_MS);
      proc.stderr.on("data", (d) => stderr.push(d));
      proc.on("error", (err) => {
        clearTimeout(killTimer);
        reject(err);
      });
      proc.on("close", (code) => {
        clearTimeout(killTimer);
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg کد ${code}: ${Buffer.concat(stderr).toString().slice(-300)}`));
      });
      proc.stdin.on("error", () => {}); // EPIPE اگه ffmpeg زودتر مرد؛ close خطا رو گزارش می‌کنه
      proc.stdin.end(pcm);
    });
    const mp3 = await fs.promises.readFile(tmpOut);
    if (mp3.length === 0) throw new Error("خروجیِ mp3 خالیه");
    return mp3;
  } finally {
    await fs.promises.unlink(tmpOut).catch(() => {});
  }
}

// ---------- تریمِ سکوت و زمان‌بندیِ جمله‌ها (روی PCM) ----------

// آستانه‌ی «صدا»: دامنه‌ی ۱۶-بیتی (~ -۴۸dBFS). Kokoro ته/اولِ هر جمله یک
// سکوتِ تقریباً صفر می‌ذاره؛ نویزِ مدل بالای این آستانه نمی‌ره.
const SILENCE_THRESHOLD_16 = 131;
const KEEP_HEAD_SEC = 0.04;
const KEEP_TAIL_SEC = 0.12;

// اندیسِ (نمونه‌ی) اولین و آخرین بخشِ صدادار؛ null اگه همه‌ش سکوته
export function findSpeechBounds(pcm, threshold = SILENCE_THRESHOLD_16) {
  const n = Math.floor(pcm.length / 2);
  let first = -1;
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (Math.abs(pcm.readInt16LE(i * 2)) > threshold) {
      first = i;
      break;
    }
  }
  if (first === -1) return null;
  for (let i = n - 1; i >= first; i--) {
    if (Math.abs(pcm.readInt16LE(i * 2)) > threshold) {
      last = i;
      break;
    }
  }
  return { first, last };
}

/**
 * chunks: [{ text, pcm }] به ترتیب. سکوتِ اولِ اولین و آخرِ آخرین تکه رو می‌بره
 * (با کمی حاشیه) و برایِ هر تکه بازه‌ی *صدادار* رو برحسبِ ثانیه (نسبت به ابتدایِ
 * صدایِ نهایی) برمی‌گردونه. سکوت‌هایِ بینِ جمله‌ها دست‌نخورده می‌مونن (مکثِ طبیعی).
 * @returns {{ pcm: Buffer, timings: {text:string,startSec:number,endSec:number}[] }}
 */
export function trimAndTime(chunks, sampleRate) {
  const bounds = chunks.map((c) => findSpeechBounds(c.pcm));
  const pcms = chunks.map((c) => c.pcm);

  const firstIdx = bounds.findIndex(Boolean);
  const lastIdx = bounds.length - 1 - [...bounds].reverse().findIndex(Boolean);
  const adjusted = bounds.map((b) => (b ? { ...b } : null));

  if (firstIdx !== -1) {
    // سرِ اولین تکه
    const keepHead = Math.round(KEEP_HEAD_SEC * sampleRate);
    const cut = Math.max(0, adjusted[firstIdx].first - keepHead);
    // تکه‌های بی‌صدایِ قبل از اولین تکه‌ی صدادار هم حذف می‌شن
    for (let i = 0; i < firstIdx; i++) pcms[i] = Buffer.alloc(0);
    pcms[firstIdx] = pcms[firstIdx].subarray(cut * 2);
    adjusted[firstIdx].first -= cut;
    adjusted[firstIdx].last -= cut;

    // ته آخرین تکه
    const keepTail = Math.round(KEEP_TAIL_SEC * sampleRate);
    const endSample = Math.min(Math.floor(pcms[lastIdx].length / 2), adjusted[lastIdx].last + 1 + keepTail);
    pcms[lastIdx] = pcms[lastIdx].subarray(0, endSample * 2);
    for (let i = lastIdx + 1; i < pcms.length; i++) pcms[i] = Buffer.alloc(0);
  }

  const timings = [];
  let offset = 0; // نمونه
  chunks.forEach((c, i) => {
    const b = adjusted[i];
    if (b && pcms[i].length > 0) {
      timings.push({
        text: c.text,
        startSec: (offset + b.first) / sampleRate,
        endSec: (offset + b.last + 1) / sampleRate,
      });
    }
    offset += Math.floor(pcms[i].length / 2);
  });

  return { pcm: Buffer.concat(pcms), timings };
}

// ---------- صف: هر بار فقط یک سنتزِ همزمان (هر کدوم یک مدلِ جدا لود می‌کنه) ----------

let queueTail = Promise.resolve();

function runExclusive(fn) {
  const run = queueTail.then(fn, fn);
  queueTail = run.catch(() => {});
  return run;
}

// ---------- API عمومی ----------

/**
 * متن رو با Kokoro به صدا تبدیل می‌کنه. خروجی با بقیه‌ی adapterهای audio هم‌شکله:
 * { buffer: Buffer, mimeType: "audio/mpeg" | "audio/wav" }.
 *
 * opts (فقط برایِ تست): { loadModule, ffmpegPath, env }
 */
export async function synthesizeKokoro({ text, voice }, opts = {}) {
  const env = opts.env || process.env;
  const skip = kokoroSkipReason(env);
  if (skip) throw new Error(skip);

  const input = String(text || "").trim();
  if (!input) throw new Error("متنی برایِ Kokoro داده نشده");
  if (!isMostlyLatinText(input)) {
    throw new Error("Kokoro فقط انگلیسی (آمریکایی/بریتانیایی) می‌خونه — این متن غیرلاتینه");
  }
  const resolvedVoice = looksLikeKokoroVoice(voice) ? voice : KOKORO_CALM_VOICE;

  return runExclusive(async () => {
    const { KokoroTTS } = await (opts.loadModule || importKokoro)();

    // اگه لود تایم‌اوت یا شکست بخوره ولی بعداً تموم بشه، session ی یتیم نمی‌مونه.
    const loading = KokoroTTS.from_pretrained(MODEL_ID, { dtype: resolveDtype(env), device: "cpu" });
    let tts;
    try {
      tts = await withTimeout(loading, LOAD_TIMEOUT_MS, "بارگذاریِ مدلِ Kokoro");
    } catch (err) {
      loading.then(disposeModel, () => {});
      throw err;
    }

    try {
      const pcmChunks = []; // [{ text, pcm }] — متنِ هر جمله برایِ زمان‌بندیِ زیرنویس لازمه
      let sampleRate = DEFAULT_SAMPLE_RATE;
      // stream() خودش متن رو جمله‌به‌جمله می‌شکنه — generate() بالایِ ~۵۱۰ توکن
      // بی‌صدا truncate می‌کنه و یک اسکریپتِ کامل خیلی بلندتره.
      // حلقه‌ی دستی (نه for-await) تا هر next() با زمانِ باقی‌مانده race بخوره؛
      // اگه یک chunk گیر کنه یا کلِ تولید از سقف بگذره، خطا می‌دیم و fallback می‌شه.
      const genMs = opts._genTimeoutMs || resolveGenTimeoutMs(env); // _genTimeoutMs فقط برایِ تست
      const startedAt = Date.now();
      const iterator = tts.stream(input, { voice: resolvedVoice })[Symbol.asyncIterator]();
      let audioSec = 0;
      try {
        for (;;) {
          const left = genMs - (Date.now() - startedAt);
          if (left <= 0) throw new Error(`تولیدِ صدایِ Kokoro: timeout بعد از ${Math.round(genMs / 1000)} ثانیه`);
          const step = await withTimeout(iterator.next(), left, "تولیدِ صدایِ Kokoro");
          if (step.done) break;
          const chunk = step.value;
          const raw = chunk?.audio;
          const samples = raw?.audio ?? raw?.data;
          if (!samples || typeof samples.length !== "number") {
            throw new Error("خروجیِ Kokoro شکلِ ناشناخته‌ای داشت (RawAudio.audio پیدا نشد)");
          }
          if (raw.sampling_rate) sampleRate = raw.sampling_rate;
          pcmChunks.push({ text: String(chunk?.text ?? ""), pcm: float32ToPcm16(samples) });
          audioSec += samples.length / sampleRate;
          // لاگِ پیشرفت — اگه کند بود تو لاگِ worker معلومه چقدر جلو رفته
          if (pcmChunks.length % 10 === 0) {
            const el = (Date.now() - startedAt) / 1000;
            console.log(`kokoro: ${pcmChunks.length} جمله، ${audioSec.toFixed(0)}ث صدا، ${el.toFixed(0)}ث سپری شده`);
          }
        }
      } catch (genErr) {
        // نذار iteratorِ یتیم تو پس‌زمینه CPU بخوره
        Promise.resolve(iterator.return?.()).catch(() => {});
        throw genErr;
      }

      if (pcmChunks.every((c) => c.pcm.length === 0)) throw new Error("Kokoro هیچ صدایی تولید نکرد");

      // سکوتِ اول/آخر بریده می‌شه (تا هوکِ ویدیو معطل نمونه) و زمانِ دقیقِ هر
      // جمله ثبت می‌شه. چون این‌جا خودمون تریم می‌کنیم، pipeline دیگه
      // trimSilenceFromAudio رو برایِ Kokoro صدا نمی‌زنه (تایمینگ جابه‌جا نشه).
      const { pcm, timings } = trimAndTime(pcmChunks, sampleRate);
      if (pcm.length === 0) throw new Error("Kokoro هیچ صدایی تولید نکرد");

      try {
        const ffmpegPath = opts.ffmpegPath || (await resolveFfmpegPath());
        return { buffer: await encodeMp3(pcm, sampleRate, ffmpegPath), mimeType: "audio/mpeg", timings };
      } catch (encErr) {
        console.warn(`kokoro: انکودِ mp3 شکست خورد — WAV برمی‌گردونیم (${encErr.message})`);
        return { buffer: pcm16ToWav(pcm, sampleRate), mimeType: "audio/wav", timings };
      }
    } finally {
      await disposeModel(tts);
    }
  });
}

// برایِ دکمه‌ی «تست اتصال» تو /providers — مدل رو لود نمی‌کنه (۹۲MB دانلود)،
// فقط می‌گه آیا اینجا مجازه و پکیج نصبه.
export async function checkKokoroAvailable(opts = {}) {
  const skip = kokoroSkipReason(opts.env || process.env);
  if (skip) return { ok: false, message: skip };
  try {
    await (opts.loadModule || importKokoro)();
    return { ok: true, message: "پکیج kokoro-js نصبه ✅ — مدل موقعِ اولین استفاده دانلود می‌شه" };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}
