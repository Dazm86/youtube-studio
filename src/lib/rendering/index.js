import { spawn } from "child_process";
import {
  buildFinalAudioFilter,
  buildLoudnormFilter,
  buildCorrectionFilter,
  parseLoudnormStats,
  resolveTargetLufs,
} from "./audioFilter.js";
import { parseQualityOutput, evaluateQuality } from "./qualityCheck.js";
import fs from "fs";
import fsp from "fs/promises";
import os from "os";
import path from "path";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import { wrapCaptionText, estimateWordTimes, buildCaptionAss } from "./captions.js";
import { tokenize } from "../script/alignTimings.js";
import {
  resolveEncoderSettings,
  buildX264Args,
  resolveEnhanceFlags,
  buildGradeFilter,
  isFilterSafePath,
  composeSegmentGraph,
  buildFeatureTiers,
} from "./videoQuality.js";

// Dynamic imports for native modules to avoid build-time issues on unsupported platforms
async function getSharp() {
  const sharp = await import("sharp");
  return sharp.default;
}

async function getMayaThumbnail() {
  const { pickMayaPose, escapeDrawtextForShort } = await import("./mayaThumbnail.js");
  return { pickMayaPose, escapeDrawtextForShort };
}

// Sync getter for direct imports (like in registry.js)
function getPickMayaPoseSync() {
  if (!pickMayaPoseSync) {
    throw new Error("pickMayaPose not initialized yet - import mayaThumbnail first");
  }
  return pickMayaPoseSync;
}

let pickMayaPoseSync = null;
getMayaThumbnail().then(({ pickMayaPose }) => { pickMayaPoseSync = pickMayaPose; }).catch(() => {});

const ffmpegPath = ffmpegInstaller.path;

// --- فاز ۳: انتخاب موزیک زمینه‌ی پویا بر اساس حس‌وحال متن ---
// Pexels هیچ API صوتی نداره (فقط عکس/کلیپ)، پس این استخر یک پوشه‌ی محلیِ
// چند تراک لو-فای/امبینتِ آزادِ کپی‌رایت است (باید در public/audio/bgm/
// قرار بگیره). هر مود اسکریپت (از همون امتیازدهیِ pickMayaPose که برای
// تامبنیل هم استفاده می‌شه) به یکی از چند بستهٔ صوتیِ گسترده‌تر نگاشت
// می‌شه؛ اگر فایل مربوطه هنوز اضافه نشده باشه (یا هیچ‌کدوم نباشه)، رندر
// به‌جای شکست خوردن، به تُن سینوسیِ مصنوعیِ قبلی برمی‌گرده — پس این فیچر
// هیچ‌وقت رندر رو خراب نمی‌کنه، فقط وقتی فایل هست کیفیت بهتری می‌ده.
//
// هر مود می‌تونه چند فایل داشته باشه (کاندید۱.mp3، کاندید۲.mp3، ...) —
// یکی رندوم انتخاب می‌شه، تا بیننده‌ی پیوسته حسِ لوپِ عین‌هم رو نگیره.
// فقط لیستِ اسمِ فایلِ اولی (بدونِ پسوندِ عددی) هم همیشه تو آرایه هست، پس
// اگه فقط همون یک فایلِ قدیمی رو داری، دقیقاً همون رفتارِ قبلی می‌مونه.
const BGM_DIR = path.join(process.cwd(), "public", "audio", "bgm");
const MOOD_TO_BGM = {
  meditating: ["calm.mp3", "calm-2.mp3", "calm-3.mp3"],
  caring: ["calm.mp3", "calm-2.mp3", "calm-3.mp3"],
  thinking: ["reflective.mp3", "reflective-2.mp3", "reflective-3.mp3"],
  surprised: ["reflective.mp3", "reflective-2.mp3", "reflective-3.mp3"],
  greeting: ["hopeful.mp3", "hopeful-2.mp3", "hopeful-3.mp3"],
  teaching: ["hopeful.mp3", "hopeful-2.mp3", "hopeful-3.mp3"],
  excited: ["uplifting.mp3", "uplifting-2.mp3", "uplifting-3.mp3"],
  confident: ["uplifting.mp3", "uplifting-2.mp3", "uplifting-3.mp3"],
};

async function pickBgmPath(fullScriptText) {
  const { pickMayaPose } = await getMayaThumbnail();
  const mood = pickMayaPose(fullScriptText || "");
  const candidates = MOOD_TO_BGM[mood] || ["hopeful.mp3"];
  const existing = candidates
    .map((f) => path.join(BGM_DIR, f))
    .filter((p) => fs.existsSync(p));
  if (existing.length === 0) return null;
  return existing[Math.floor(Math.random() * existing.length)];
}

// چون رم سرور محدوده (پلن رایگان Render، ۵۱۲ مگابایت)، هیچ‌وقت بیشتر از این
// تعداد عکس/کلیپ رو در یک اجرای FFmpeg همزمان باز نمی‌کنیم. با BATCH_SIZE=1،
// هر عکس کاملاً جدا رندر می‌شه (بیشترین امنیت حافظه، حتی اگه بعداً فیلترهای
// سنگین‌تری اضافه بشه)؛ در آخر همه‌ی تکه‌ها به‌هم می‌چسبن.
const BATCH_SIZE = 1;

async function runFfmpeg(args, { stdinData } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ["pipe", "pipe", "pipe"] });
    const chunks = [];
    proc.stdout.on("data", (c) => chunks.push(c));
    let stderr = "";
    proc.stderr.on("data", (c) => (stderr += c.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg exit ${code}: ${stderr}`));
    });
    if (stdinData) proc.stdin.write(stdinData);
    proc.stdin.end();
  });
}

// مثلِ runFfmpeg ولی stderrِ اجرایِ موفق رو برمی‌گردونه (loudnorm آمار رو اونجا چاپ می‌کنه)
async function runFfmpegStderr(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (c) => (stderr += c.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve(stderr);
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-500)}`));
    });
  });
}

// ---------- توابع کمکی رندر ----------

// فیکسِ ۲۰۲۶-۰۸-۲۱ — زیرنویسِ روی ویدیو (drawtext) عرض/wrap نداشت؛
// x=(w-text_w)/2 وسط‌چین می‌کنه ولی اگه text_w از عرضِ ویدیو بیشتر
// باشه (که برای هر جمله‌ی نسبتاً بلندی در fontsize=48 پیش میاد)، متن
// از هر دو طرف می‌زنه بیرون — دقیقاً چیزی که تو خروجیِ واقعی دیده شد.
// عرضِ هر کاراکتر اینجا مستقیم از خودِ فایلِ فونتِ پروژه
// (public/fonts/DejaVuSans-Bold.ttf) با PIL استخراج و در برابرِ
// اندازه‌گیریِ واقعیِ چند جمله راستی‌آزمایی شد (خطای کمتر از ۰.۰۵٪).
// واحد: ۱۰۰۰ یونیت = یک em (استانداردِ طراحیِ فونت).
// جدولِ عرضِ کاراکترها، measureTextWidthPx و wrapCaptionText به
// rendering/captions.js منتقل شدن (منطقِ خالص، قابلِ تست بدونِ node_modules)؛
// این‌جا import می‌شن (بالایِ فایل).

// extra: فیلترهایِ اضافه (مثلاً loop) که باید *قبل از* برچسبِ [v0] تو همون زنجیره بیان.
// (۲۰۲۶-۱۲-۱۹ فیکس: قبلاً ",loop=…" بعد از [v0] چسبونده می‌شد؛ ffmpeg اون رو یک
// فیلترِ بی‌ورودی می‌دید و با «Cannot find a matching stream for unlabeled input pad
// loop» رندر رو می‌شکست — هر وقت کلیپ کوتاه‌تر از سگمنت بود.)
// cover=true (کلیپ‌هایِ ویدیویی): ۲۰۲۶-۱۲-۲۱ — قابِ کامل رو پر می‌کنه (increase + crop) به‌جایِ
// contain+pad؛ در ویدیوی واقعی کلیپی که نسبتش کمی باریک‌تر بود نوارِ مشکیِ ~۲۲px چپ/راست می‌گرفت.
// فقط چند درصدِ لبه‌ها بریده می‌شه. عکسِ کاور (buildScaleFilter بدونِ cover) همون contain می‌مونه.
function buildScaleFilter(targetW, targetH, extra = "", { cover = false } = {}) {
  if (cover) {
    return `[0:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}${extra}[v0]`;
  }
  return `[0:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=black@1${extra}[v0]`;
}

// افکتِ Ken Burns (زومِ آرومِ رو عکسِ ثابت) — اضافه‌شدِ ۲۰۲۶-۰۸-۲۲، طبقِ
// نقدِ Gemini («تصاویر پس‌زمینه همچنان به‌صورت عکس‌های ثابت تعویض
// می‌شوند... زومِ آروم جلوه‌ی بسیار زنده‌تری می‌ده»). برخلافِ
// buildScaleFilter (که کلِ عکس رو با پدینگِ مشکی جا می‌ده، «contain»)،
// اینجا عکس رو بزرگ‌تر از قابِ نهایی اسکیل می‌کنیم («cover»، بدونِ
// پدینگ) تا zoompan همیشه رزولوشنِ کافی برای زوم داشته باشه، بدونِ
// این‌که لبه‌ی مشکی یا پیکسلی‌شدن دیده بشه. با ffmpegِ واقعی تست شد.
function buildKenBurnsFilter(targetW, targetH, durationSec, fps) {
  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const upscaleW = targetW * 2;
  const upscaleH = targetH * 2;
  const zoomEnd = 1.12; // زومِ نهاییِ ظریف — ۱۲٪، نه چیزِ چشمگیر
  const zoomStep = (zoomEnd - 1) / totalFrames;
  return (
    `[0:v]scale=${upscaleW}:${upscaleH}:force_original_aspect_ratio=increase,` +
    `crop=${upscaleW}:${upscaleH},` +
    `zoompan=z='min(zoom+${zoomStep.toFixed(6)},${zoomEnd})':d=${totalFrames}:s=${targetW}x${targetH}:fps=${fps}[v0]`
  );
}

function buildCaptionFilter(captionLine, videoW, videoH, fontPath, fontsize, lineIndex, inLabel = "v0") {
  const margin = Math.round(videoH * 0.08);
  // فیکسِ ۲۰۲۶-۰۸-۲۱ — `\'` به‌عنوان escape برای آپاستروف تو یک مقدارِ
  // تکی‌کوتیشن‌شده‌ی ffmpeg اصلاً کار نمی‌کنه (برخلافِ escapeِ معمولیِ
  // shell) — با ffmpegِ واقعی تست شد: دقیقاً همون خطای «Output with
  // label 'v1' does not exist» رو می‌ده، چون کوتیشن زودتر از موعد بسته
  // می‌شه و بقیه‌ی رشته دیگه به‌عنوان متنِ داخلِ کوتیشن خونده نمی‌شه. چون
  // اسکریپت‌های انگلیسی پر از آپاستروفن («I've»، «don't»، «Alex's»)، این
  // عملاً هر رندرِ لانگی که به این خط می‌رسید رو می‌شکست. به‌جای escapeِ
  // درستِ ffmpeg (که پیچیده‌تره: '\''), از همون ترفندی استفاده می‌کنیم
  // که mayaThumbnail.js و script/timing.js از قبل برای همین دقیقاً
  // مشکل استفاده می‌کنن: آپاستروف رو با کوتیشنِ گردِ یونیکد (’) عوض
  // می‌کنیم — دیگه اصلاً کاراکترِ خاصِ ffmpeg نیست، نیازی به escape نداره.
  const escaped = captionLine.text
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\u2019")
    .replace(/%/g, "\\%")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");

  // wrap رو *قبل* از escapeِ کوتیشن/کولون انجام می‌دیم که اندازه‌گیریِ
  // عرض رو خراب نکنه (کاراکترهای escape‌شده تو رندرِ نهایی حذف می‌شن،
  // پس نباید تو محاسبه‌ی عرض حساب بشن) — برای همین wrap رو رو متنِ
  // escapeشده اجرا می‌کنیم ولی چون escapeِ همین چند کاراکتر طولِ رشته
  // رو عملاً عوض نمی‌کنه (فقط یک بک‌اسلش قبلش میاد که ffmpeg موقعِ
  // نمایش حذفش می‌کنه)، تفاوتِ عرضِ واقعی ناچیزه.
  const maxWidthPx = videoW * 0.92;
  const wrappedLines = wrapCaptionText(escaped, fontsize, maxWidthPx);
  const wrappedText = wrappedLines.join("\n");

  const xExpr = `(w-text_w)/2`;
  const yExpr = `h-${margin}-text_h`;
  return `[${inLabel}]drawtext=fontfile=${fontPath}:text='${wrappedText}':fontsize=${fontsize}:fontcolor=white:borderw=3:bordercolor=black@0.8:x=${xExpr}:y=${yExpr}:line_spacing=8[v1]`;
}

// موقعیت/اندازه‌ی اورلیِ مایا.
// تاریخچه: ۲۰۲۶-۰۸-۲۲ پایین‌وسط بود و زیرنویس رو می‌پوشوند → رفت بالا-راست.
// ۲۰۲۶-۱۲-۲۱ — بالا-راستِ Shorts زیرِ آیکون‌هایِ جستجو/منوی یوتیوبه، پس طبقِ
// درخواست رفت پایین-چپ، *بالایِ زیرنویس* (پایینِ Short هم زیرِ نامِ کانال/دکمه‌هاست).
// فاصله از پایین = حاشیه‌یِ زیرنویس + تخمینِ ارتفاعِ ۲ خط + یک فاصله.
// اندازه: همه‌ی چهار حالتِ هر پوز (و همه‌ی پوزها) روی «یک بومِ ثابت» (ارتفاعِ ثابت،
// عرضِ ثابت، شفاف) نرمال می‌شن؛ پس بینِ سگمنت‌ها/کراس‌فید/باز-بسته‌شدنِ دهن
// نه اندازه‌ی مایا عوض می‌شه نه جاش (قبلاً هر عکس جدا «fit» می‌شد و عکسِ پایه با
// بقیه هم‌اندازه نبود).
const MAYA_SCALE_RATIO = 0.22;
const MAYA_MARGIN_RATIO = 0.035;
const MAYA_CANVAS_ASPECT = 1.5; // عرضِ بوم = ۱.۵ × ارتفاع؛ عکس‌هایِ پهن‌تر کوچک می‌شن تا جا بشن
export function mayaGeometry(videoW, videoH, env = process.env) {
  const portrait = videoH > videoW;
  const even = (v) => Math.round(v / 2) * 2;
  const canvasH = even(Math.min(videoW, videoH) * MAYA_SCALE_RATIO);
  const canvasW = even(canvasH * MAYA_CANVAS_ASPECT);
  const marginX = Math.round(videoW * MAYA_MARGIN_RATIO);
  const envPct = Number(env.CAPTION_MARGIN_PCT);
  const capMargin = Number.isFinite(envPct) && envPct >= 2 && envPct <= 40 ? envPct / 100 : portrait ? 0.22 : 0.08;
  const captionBlock = portrait ? 0.10 : 0.16; // ~۲ خطِ زیرنویس
  const bottom = Math.round(videoH * (capMargin + captionBlock + 0.02));
  return { canvasW, canvasH, marginX, bottom };
}

function mayaOverlayExpr(videoW, videoH) {
  const g = mayaGeometry(videoW, videoH);
  return `${g.marginX}:H-h-${g.bottom}`;
}

// عکس → بومِ ثابتِ شفاف؛ ارتفاعِ ثابت، چپ/پایین‌چین (کنارِ هم‌ترازِ ثابت)
function mayaNormalize(inLabel, outLabel, videoW, videoH) {
  const { canvasW, canvasH } = mayaGeometry(videoW, videoH);
  return (
    `[${inLabel}]format=rgba,scale=${canvasW}:${canvasH}:force_original_aspect_ratio=decrease,` +
    `pad=${canvasW}:${canvasH}:0:oh-ih:color=black@0[${outLabel}]`
  );
}

function buildMayaFilter(poseImgPath, videoW, videoH) {
  return `${mayaNormalize("1:v", "maya", videoW, videoH)};[v1][maya]overlay=${mayaOverlayExpr(videoW, videoH)}[v2]`;
}

// ---------- انیمیشنِ مایا (پلک‌زدن + باز/بسته‌شدنِ دهن) ----------
//
// اضافه‌شدِ ۲۰۲۶-۰۸-۲۲ — قبلاً یک عکسِ ثابت (پوزِ بدونِ پسوند) رو کل
// سگمنت روی ویدیو overlay می‌شد. برای هر پوز، ۴ حالت از قبل تو
// public/maya/ موجوده: پایه (دهن‌بسته/چشم‌باز)، -blink (دهن‌بسته/
// چشم‌بسته)، -talk (دهن‌باز/چشم‌باز)، -talk-blink (دهن‌باز/چشم‌بسته).
// این تابع بینِ این ۴ تا، طیِ کلِ سگمنت، یک توالیِ زمان‌بندی‌شده می‌سازه:
// دهن هر ~۰.۲۸ ثانیه باز/بسته می‌شه (شبیه‌سازیِ حرکتِ حرف‌زدن)، و هر
// چند تیک یک‌بار (~۳ ثانیه) یک پلکِ کوتاه هم اضافه می‌شه.
//
// نکته‌ی مهم: عکسِ پایه اندازه‌اش با سه‌تای دیگه فرق داره (احتمالاً جدا
// تولید شده)، برخلافِ -blink/-talk/-talk-blink که دقیقاً هم‌اندازه و
// هم‌ترازن. یعنی وقتی نوبتِ عکسِ پایه می‌شه، یک پرشِ بصریِ کوچیک ممکنه
// دیده بشه — این ریسک آگاهانه پذیرفته شد (جایگزینش این بود که دهن هیچ‌وقت
// بسته نشه، که طبیعی‌تر به‌نظر نمی‌رسید).
const MAYA_TICK_SEC = 0.28;
const MAYA_BLINK_EVERY_TICKS = Math.round(3.2 / MAYA_TICK_SEC);

function buildMayaAnimationBuckets(durationSec) {
  const buckets = { base: [], blink: [], talk: [], talkBlink: [] };
  let t = 0;
  let tickIndex = 0;
  let nextBlinkTick = MAYA_BLINK_EVERY_TICKS + Math.floor(Math.random() * 4);
  while (t < durationSec) {
    const end = Math.min(t + MAYA_TICK_SEC, durationSec);
    const mouthOpen = tickIndex % 2 === 1;
    const blinking = tickIndex === nextBlinkTick;
    if (blinking) {
      nextBlinkTick = tickIndex + MAYA_BLINK_EVERY_TICKS + Math.floor(Math.random() * 4);
    }
    const key = mouthOpen ? (blinking ? "talkBlink" : "talk") : blinking ? "blink" : "base";
    buckets[key].push([t, end]);
    t = end;
    tickIndex++;
  }
  return buckets;
}

function mayaEnableExpr(ranges) {
  if (ranges.length === 0) return "0";
  return ranges.map(([s, e]) => `between(t,${s.toFixed(3)},${e.toFixed(3)})`).join("+");
}

// poseFiles: { base, blink, talk, talkBlink } — چهار مسیرِ فایل، همه از
// قبل تأییدشده که وجود دارن. ffmpeg inputهاشون به ترتیب index ۱ تا ۴
// اضافه می‌شن (۰ خودِ ویدیوی سگمنته).
function buildMayaAnimationFilter(videoW, videoH, durationSec) {
  const buckets = buildMayaAnimationBuckets(durationSec);

  // هر ۴ حالت روی همان بومِ ثابت نرمال می‌شن (mayaNormalize) → اندازه/جا یکسان
  let filter =
    mayaNormalize("1:v", "m_base", videoW, videoH) + ";" +
    mayaNormalize("2:v", "m_blink", videoW, videoH) + ";" +
    mayaNormalize("3:v", "m_talk", videoW, videoH) + ";" +
    mayaNormalize("4:v", "m_talkblink", videoW, videoH) + ";";

  const stages = [
    ["m_base", buckets.base],
    ["m_blink", buckets.blink],
    ["m_talk", buckets.talk],
    ["m_talkblink", buckets.talkBlink],
  ];

  const overlayPos = mayaOverlayExpr(videoW, videoH);
  let prevLabel = "v1";
  stages.forEach(([inputLabel, ranges], idx) => {
    const outLabel = idx === stages.length - 1 ? "v2" : `vov${idx}`;
    filter += `[${prevLabel}][${inputLabel}]overlay=${overlayPos}:enable='${mayaEnableExpr(ranges)}'[${outLabel}];`;
    prevLabel = outLabel;
  });

  return filter.slice(0, -1); // یک ; اضافه‌ی آخر رو حذف کن
}

// ---------- تابع اصلی رندر ----------

// ورودی:
// - script: متن کاملِ روایت
// - segments: آرایه‌ی { text, startSec, endSec } برای زیرنویس
// - assets: آرایه‌ی { type: "image"|"video", path|buffer, durationSec?, loop? }
// - outputPath: مسیر فایل خروجی
// - opts: { width, height, fps, fontPath, fontSize, bgmPath?, bgmVolume? }
// خروجی: { durationSec }

async function renderVideo({
  script,
  segments,
  assets,
  outputPath,
  opts = {},
}) {
  const {
    width = 1920,
    height = 1080,
    fps = 30,
    fontPath = path.join(process.cwd(), "public", "fonts", "DejaVuSans-Bold.ttf"),
    fontSize = 48,
    bgmPath,
    bgmVolume = 0.12,
    // ۲۰۲۶-۰۹-۰۷ — یوتیوب تامبنیلِ سفارشی برایِ Shorts رو از API قبول
    // نمی‌کنه (مستندِ رسمی + یک باگ‌ریپورتِ بازِ خودِ گوگل)، پس به‌جاش
    // خودِ عکسِ تامبنیل رو به‌عنوانِ یک فریمِ ثابت و خیلی کوتاه، قبل از
    // محتوایِ اصلی، تویِ خودِ ویدیو می‌ذاریم — چیزی که یوتیوب برایِ
    // پیش‌نمایشِ Shorts معمولاً از یک فریمِ اول استفاده می‌کنه. تست شد
    // با ffmpegِ واقعی (concat + adelay رویِ روایت، نه BGM) قبل از اینکه
    // این‌جا نوشته بشه.
    coverImageBuffer = null,
    coverDurationSec = 0.4,
    // ۲۰۲۶-۱۲-۱۹ — صدایِ آماده (همون که pipeline تریم/اندازه‌گیری کرده و زمان‌بندیِ
    // سگمنت‌ها و زیرنویس رویِ اون حساب شده). اگه داده نشه (مثلاً صدازننده‌ی
    // قدیمی)، مثلِ قبل از نو TTS ساخته می‌شه.
    audioBuffer = null,
  } = opts;

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "render-"));
  const segmentFiles = [];
  // ۲۰۲۶-۱۲-۱۹ — همه‌ی تکه‌ها (کاور هم) با *یک* تنظیماتِ x264 انکود می‌شن، چون
  // concat با «-c copy» به SPS/PPSِ یکسان بینِ تکه‌ها نیاز داره.
  const encoderArgs = buildX264Args(resolveEncoderSettings());
  const flags = resolveEnhanceFlags();

  try {
    // ۰. فریمِ کاور (اختیاری) — اگه باشه، همیشه سگمنتِ صفرمه، قبل از
    // هر محتوایی. عمداً ثابته (بدونِ Ken Burns/زیرنویس/مایا) — یک
    // فلشِ کوتاه و واضح، نه یک انیمیشن.
    if (coverImageBuffer && coverDurationSec > 0) {
      const coverPath = path.join(tmpDir, "cover.png");
      await fsp.writeFile(coverPath, coverImageBuffer);
      const coverOut = path.join(tmpDir, "cover_seg.mp4");
      await runFfmpeg([
        "-y",
        "-loop", "1",
        "-i", coverPath,
        "-filter_complex", buildScaleFilter(width, height),
        "-map", "[v0]",
        "-t", String(coverDurationSec),
        "-r", String(fps),
        ...encoderArgs,
        coverOut,
      ]);
      segmentFiles.push(coverOut);
    }

    // ۱. برای هر سگمنت (خط زیرنویس) یک ویدیو کوتاه بساز
    //
    // ۲۰۲۶-۱۲-۱۹ — بهبودِ کیفیتِ تصویر. هر سگمنت اول با «گرافِ پیشرفته» ساخته
    // می‌شه: گریدِ رنگیِ یکدست، کراس‌فیدِ کوتاه از فریمِ آخرِ سگمنتِ قبل (بدونِ
    // xfade، چون ffmpegِ باندل‌شده قدیمیه)، و زیرنویسِ ASS (حداکثر ۲ خط، کلمه‌ی
    // در حالِ گفته‌شدن طلایی). اگه ffmpegِ دیپلوی‌شده هر کدوم رو نشناسه سگمنت
    // شکست می‌خوره، و با زیرمجموعه‌هایِ کوچک‌تر (تا گرافِ قدیمیِ کامل) دوباره تلاش
    // می‌شه؛ فقط قابلیتِ خراب تا آخرِ همین رندر خاموش می‌مونه — هیچ رندری به‌خاطرِ این‌ها
    // کلاً خراب نمی‌شه. کلیدهایِ خاموش‌کردن: videoQuality.js (VIDEO_ENHANCE و ...).
    const contentIdx = segments.map((s, i) => (s.endSec - s.startSec > 0 ? i : -1)).filter((i) => i >= 0);
    const lastContentIndex = contentIdx.length ? contentIdx[contentIdx.length - 1] : -1;
    const fontsDir = path.dirname(fontPath);
    const featureState = {
      ass: flags.ass && isFilterSafePath(tmpDir) && isFilterSafePath(fontsDir),
      grade: flags.grade,
      xfade: flags.xfadeSec > 0,
    };
    let prevSnapPath = null; // فریمِ آخرِ پس‌زمینه‌ی سگمنتِ قبل (JPEG)، برایِ کراس‌فید

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const dur = seg.endSec - seg.startSec;
      if (dur <= 0) {
        prevSnapPath = null;
        continue;
      }

      // انتخاب asset متناسب (Round-robin ساده)
      const asset = assets[i % assets.length];
      let inputArg;
      let baseFilter;

      if (asset.type === "video") {
        const clipPath = path.join(tmpDir, `clip_${i}.mp4`);
        if (Buffer.isBuffer(asset.buffer)) {
          await fsp.writeFile(clipPath, asset.buffer);
        } else {
          await fsp.copyFile(asset.path, clipPath);
        }
        inputArg = ["-i", clipPath];
        // برای ویدیو: اسکیل/پد + لپ در صورت نیاز
        const loopExtra =
          asset.loop || dur > asset.durationSec
            ? `,loop=loop=-1:size=${Math.ceil(fps * (asset.durationSec || dur))},setpts=N/${fps}/TB`
            : "";
        baseFilter = buildScaleFilter(width, height, loopExtra, { cover: true });
      } else {
        // عکس: قبلاً یک فریمِ کاملاً ثابت بود؛ حالا زومِ آرومِ Ken Burns
        const imgPath = path.join(tmpDir, `img_${i}.png`);
        if (Buffer.isBuffer(asset.buffer)) {
          await fsp.writeFile(imgPath, asset.buffer);
        } else {
          await fsp.copyFile(asset.path, imgPath);
        }
        inputArg = ["-loop", "1", "-i", imgPath];
        baseFilter = buildKenBurnsFilter(width, height, dur, fps);
      }

      // مایا (اگر اسکریپت کلی هست) — انیمیشنِ پلک/دهن، ۲۰۲۶-۰۸-۲۲
      let mayaInputArg = [];
      let mayaFilter = null; // "[v1]…[v2]"
      if (script) {
        // pickMayaPose از متن کل اسکریپت موود می‌گیره
        const { pickMayaPose } = await getMayaThumbnail();
        const pose = pickMayaPose(script);
        // فیکسِ ۲۰۲۶-۰۸-۲۱ — این مسیر (public/assets/images/maya/) هیچ‌وقت
        // وجود نداشته (فقط تو REORGANIZATION_PLAN.md به‌عنوان هدفِ آینده
        // بود، هیچ‌وقت واقعاً اجرا نشد)؛ چون با fs.existsSync گارد شده
        // بود، هیچ ارور نمی‌داد — فقط اورلی مایا بی‌صدا هیچ‌وقت اضافه
        // نمی‌شد. فایل‌های واقعیِ پوزها تو public/maya/ان.
        const mayaDir = path.join(process.cwd(), "public", "maya");
        const posePaths = {
          base: path.join(mayaDir, `${pose}.png`),
          blink: path.join(mayaDir, `${pose}-blink.png`),
          talk: path.join(mayaDir, `${pose}-talk.png`),
          talkBlink: path.join(mayaDir, `${pose}-talk-blink.png`),
        };
        const allExist = Object.values(posePaths).every((p) => fs.existsSync(p));
        if (allExist) {
          mayaFilter = buildMayaAnimationFilter(width, height, dur);
          mayaInputArg = [
            "-loop", "1", "-i", posePaths.base,
            "-loop", "1", "-i", posePaths.blink,
            "-loop", "1", "-i", posePaths.talk,
            "-loop", "1", "-i", posePaths.talkBlink,
          ];
        } else if (fs.existsSync(posePaths.base)) {
          // اگه یکی از ۴ حالت جا افتاده بود، حداقل همون رفتارِ قبلی
          // (عکسِ ثابتِ پایه) رو داشته باشیم، نه این‌که کل اورلی رو از دست بدیم
          mayaFilter = buildMayaFilter(posePaths.base, width, height);
          mayaInputArg = ["-i", posePaths.base];
        }
      }
      // برچسب‌هایِ [1:v]..[4:v] مایا ثابتن؛ ورودیِ کراس‌فید همیشه *بعد* از اون‌ها می‌آد
      const mayaInputCount = mayaInputArg.filter((a) => a === "-i").length;

      // زیرنویسِ ASS این سگمنت (زمانِ کلمه‌ها نسبت به شروعِ سگمنت)
      let assPath = null;
      if (featureState.ass) {
        const segWords =
          Array.isArray(seg.words) && seg.words.length > 0
            ? seg.words.map((w) => ({ text: w.text, start: w.start - seg.startSec, end: w.end - seg.startSec }))
            : estimateWordTimes(tokenize(seg.text), 0, dur);
        const built = buildCaptionAss({
          words: segWords,
          durationSec: dur,
          videoW: width,
          videoH: height,
          fontsize: fontSize,
        });
        if (built) {
          assPath = path.join(tmpDir, `cap_${i}.ass`);
          await fsp.writeFile(assPath, built.ass, "utf8");
        }
      }

      const needSnapshot = i < lastContentIndex;
      const segOut = path.join(tmpDir, `seg_${i}.mp4`);
      const snapFile = path.join(tmpDir, `snap_${i}.jpg`);

      // «پله»هایِ تلاش: همه‌ی قابلیت‌هایِ روشن → زیرمجموعه‌هایِ کوچک‌تر → گرافِ قدیمی
      const tiers = buildFeatureTiers(featureState);

      let lastErr = null;
      let rendered = false;
      for (let t = 0; t < tiers.length && !rendered; t++) {
        const tier = tiers[t];
        const useXfade = tier.xfade && !!prevSnapPath;
        const xfSec = Math.min(flags.xfadeSec, dur / 3);
        const wantSnap = needSnapshot && tier.xfade;
        const useAss = tier.ass && !!assPath;

        const graph = composeSegmentGraph({
          baseFilter,
          gradeFilter: tier.grade ? buildGradeFilter() : null,
          snapshot: wantSnap ? { threshold: dur - 0.3 } : null,
          crossfade: useXfade ? { inputIndex: 1 + mayaInputCount, sec: xfSec } : null,
          captionFn: useAss
            ? (inLabel) => `[${inLabel}]ass=filename=${assPath}:fontsdir=${fontsDir}[v1]`
            : (inLabel) => buildCaptionFilter(seg, width, height, fontPath, fontSize, i, inLabel),
          mayaFilter,
        });

        const args = [
          "-y",
          ...inputArg,
          ...mayaInputArg,
          ...(useXfade
            ? ["-loop", "1", "-framerate", String(fps), "-t", xfSec.toFixed(3), "-i", prevSnapPath]
            : []),
          "-filter_complex", graph.filter,
          "-map", `[${graph.videoLabel}]`,
          "-t", String(dur),
          "-r", String(fps),
          ...encoderArgs,
          segOut,
        ];
        if (graph.snapLabel) {
          // آخرین فریمِ انتخاب‌شده فایل رو بازنویسی می‌کنه (-update 1) → فریمِ آخرِ سگمنت
          // (-vsync نمی‌ذاریم: تو ffmpegِ جدید سراسریه و با -rِ خروجیِ اول تناقض می‌شه؛
          // muxerِ image2 خودش بدونِ حذف/تکرارِ فریم می‌نویسه.)
          args.push("-map", `[${graph.snapLabel}]`, "-t", String(dur), "-q:v", "3", "-f", "image2", "-update", "1", snapFile);
        }

        try {
          await fsp.rm(snapFile, { force: true }).catch(() => {});
          await runFfmpeg(args);
          rendered = true;
          if (t > 0) {
            // قابلیتی که تو پله‌ی قبلی بود و این‌جا نیست، تا آخرِ رندر خاموش می‌شه
            featureState.ass = tier.ass;
            featureState.grade = tier.grade;
            featureState.xfade = tier.xfade;
            console.warn(
              `render: بهبودهایِ تصویر تا آخرِ این رندر محدود شد (ass=${tier.ass} grade=${tier.grade} xfade=${tier.xfade})`
            );
          }
        } catch (err) {
          lastErr = err;
          if (t < tiers.length - 1) {
            console.warn(
              `render: سگمنت ${i} با گرافِ پیشرفته شکست خورد، پله‌ی ساده‌تر امتحان می‌شه: ${String(err.message).slice(-300)}`
            );
          }
        }
      }
      if (!rendered) throw lastErr;

      segmentFiles.push(segOut);
      prevSnapPath = null;
      if (needSnapshot && featureState.xfade) {
        const st = await fsp.stat(snapFile).catch(() => null);
        if (st && st.size > 0) prevSnapPath = snapFile;
      }
    }

    // ۲. کانکت کردن همه سگمنت‌ها (concat demuxer)
    //
    // شبکه‌ی ایمنی (از ۲۰۲۶-۰۸-۱۸): قبل از این‌جا segmentFiles می‌تونست
    // خالی باشه (هیچ سگمنتی ساخته نشد) یا یکی از فایل‌هاش ۰ بایت/ناموجود
    // باشه، و concat demuxer به‌جای یک خطای واضح فقط می‌گفت
    // «concat.txt: Invalid data found when processing input» — که معلوم
    // نمی‌کرد مشکل از کجاست. این‌جا صریح چک می‌کنیم تا خطا همون‌جایی که
    // واقعاً رخ داده مشخص بشه.
    if (segmentFiles.length === 0) {
      throw new Error(
        "هیچ سگمنتی برای رندر ساخته نشد — احتمالاً همه‌ی durationها صفر/منفی بودن یا اسکریپت/مدیا خالی بود."
      );
    }
    for (const f of segmentFiles) {
      let stat;
      try {
        stat = await fsp.stat(f);
      } catch {
        throw new Error(`فایلِ سگمنتِ رندرشده گم شده: ${f}`);
      }
      if (stat.size === 0) {
        throw new Error(`فایلِ سگمنتِ رندرشده خالیه (۰ بایت) — ffmpeg موفق اعلام کرد ولی خروجی واقعی نساخت: ${f}`);
      }
    }

    const listPath = path.join(tmpDir, "concat.txt");
    await fsp.writeFile(
      listPath,
      segmentFiles.map((f) => `file '${f}'`).join("\n")
    );

    const concatOut = path.join(tmpDir, "concat.mp4");
    await runFfmpeg([
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listPath,
      "-c",
      "copy",
      concatOut,
    ]);

    // ۳. صدایِ روایت
    //
    // ۲۰۲۶-۱۲-۱۹ — قبلاً این‌جا *دوباره* synthesizeSpeech صدا زده می‌شد (صدایِ
    // pipeline فقط برایِ اندازه‌گیریِ مدت استفاده می‌شد و دور ریخته می‌شد):
    // دو برابر هزینه/زمان (روی Kokoro: دو بار لودِ مدل)، و صدایِ دوم می‌تونست
    // با اولی فرق کنه (مکث/تلفظِ متفاوت) → زیرنویس و رسانه از صدا جدا می‌افتادن.
    // الان همون audioBufferِ pipeline استفاده می‌شه.
    const ttsPath = path.join(tmpDir, "tts.mp3");
    let ttsBuffer = Buffer.isBuffer(audioBuffer) && audioBuffer.length > 0 ? audioBuffer : null;
    if (!ttsBuffer) {
      ({ buffer: ttsBuffer } = await import("../providers/router.js").then((m) =>
        m.synthesizeSpeech({ text: script })
      ));
    }
    await fsp.writeFile(ttsPath, ttsBuffer);

    // ۴. ترکیب صدا + ویدیو (+ BGM اختیاری)
    //
    // فیکسِ ۲۰۲۶-۰۸-۲۰ — دو باگ که از بررسیِ اولیه (۲۰۲۶-۰۸-۱۸) مونده
    // بودن، امروز با اولین رندرِ واقعیِ worker بالاخره لو رفتن:
    // ۱. قبلاً `filter` با `[0:v]copy[v]` مقداردهی اولیه می‌شد، ولی توی
    //    *هر دو* شاخه‌ی if/else بلافاصله overwrite می‌شد (نه append) —
    //    یعنی گره‌ی ویدیو همیشه گم می‌شد و `-map [v]` به یک pad ناموجود
    //    اشاره می‌کرد → دقیقاً همون ارورِ «Output with label 'v' does
    //    not exist». چون ویدیو اصلاً نیازی به فیلتر نداره (کارِ ترکیب/
    //    زیرنویس/مایا از قبل رو تک‌تک سگمنت‌ها انجام شده)، دیگه از
    //    filter_complex برای ویدیو استفاده نمی‌کنیم — مستقیم `-map 0:v`
    //    با `-c:v copy`، که هم این باگ رو حل می‌کنه هم باگِ بعدی رو:
    // ۲. `-c:v copy` با یک stream که از filter_complex میاد اصلاً برای
    //    ffmpeg مجاز نیست («Filtering and streamcopy cannot be used
    //    together») — با حذفِ فیلترِ ویدیو، `-map 0:v` دیگه از هیچ
    //    filter graphی نمیاد، پس `-c:v copy` معتبره.
    // ۳. تو حالتِ BGM، `[1:a]` (روایتِ TTS) کم می‌شد نه `[2:a]` (خودِ
    //    موزیک) — برعکسِ منطقِ درست؛ اینجا هم سواپ شد.
    const finalArgs = [
      "-y",
      "-i",
      concatOut,
      "-i",
      ttsPath,
    ];
    // ۲۰۲۶-۰۹-۰۷ — اگه فریمِ کاور اضافه شده، ویدیو الان coverDurationSec
    // ثانیه بلندتر از قبله؛ روایت (نه BGM — BGM از t=0 پخش می‌مونه، حتی
    // زیرِ خودِ فریمِ کاور) باید به همون اندازه دیر شروع بشه، وگرنه صدا
    // زودتر از تصویرِ متناظرش میاد. سینتکسِ `adelay=ms|ms` (نه
    // `adelay=ms:all=1`) عمداً انتخاب شده — طبقِ همین فایل زیرِ «Known
    // constraints»، ffmpegِ استاتیکِ دیپلوی‌شده مالِ حدودِ ۲۰۱۸ه و قبلاً
    // یک option جدیدتر (`force_divisible_by`) رو نداشت؛ `adelay=ms|ms`
    // از همون commitِ اولیه‌ی خودِ این فیلتر (۲۰۱۳) وجود داره، پس مطمئناً
    // پشتیبانی می‌شه. مقدارِ دوم برایِ سیگنالِ stereo لازمه؛ اگه صدا
    // mono باشه، طبقِ مستندِ ffmpeg مقدارِ اضافه بی‌صدا نادیده گرفته
    // می‌شه، نه ارور — هردو حالت با ffmpegِ واقعی تست شد.
    const coverActive = coverImageBuffer && coverDurationSec > 0;
    const delayMs = coverActive ? Math.round(coverDurationSec * 1000) : 0;
    const hasBgm = !!(bgmPath && fs.existsSync(bgmPath));
    if (hasBgm) finalArgs.push("-i", bgmPath);
    // ۲۰۲۶-۱۰-۰۱ — نرمال‌سازیِ بلندیِ صدا (loudnorm) + fade in/out رویِ BGM،
    // با fallback: اگه ffmpegِ دیپلوی‌شده (قدیمی) با loudnorm شکست بخوره،
    // یک‌بار بدونِ اون دوباره تلاش می‌کنیم — تا هیچ رندری به‌خاطرِ این
    // قابلیتِ اضافی کلاً خراب نشه. DISABLE_LOUDNORM=true هم خاموشش می‌کنه.
    const totalDurationSec = hasBgm ? await probeDurationSec(concatOut) : 0;
    // بالاگذرِ ۸۰Hz رویِ روایت (AUDIO_HIGHPASS_HZ=0 خاموشش می‌کنه)
    const envHp = process.env.AUDIO_HIGHPASS_HZ;
    const highpassHz = envHp !== undefined && envHp !== "" && Number.isFinite(Number(envHp)) ? Number(envHp) : 80;
    const wantNormalize = process.env.DISABLE_LOUDNORM !== "true";
    const targetLufs = resolveTargetLufs();
    const buildArgs = (normalize, loudnorm = null) => [
      ...finalArgs,
      "-filter_complex",
      buildFinalAudioFilter({ hasBgm, bgmVolume, delayMs, totalDurationSec, normalize, highpassHz, loudnorm }),
      "-map", "0:v",
      "-map", "[a]",
      "-c:v", "copy",
      "-c:a", "aac",
      "-b:a", "128k",
      "-shortest",
      // moov اول فایل: پخشِ سریع‌تر تو یوتیوب/مرورگر (فقط جابه‌جاییِ متادیتا، بدونِ ری‌انکود)
      "-movflags", "+faststart",
      outputPath,
    ];
    // ۲۰۲۶-۱۲-۲۱ — گذرِ اندازه‌گیری (فقط صدا، خروجیِ null) برایِ loudnorm دو‌گذره.
    // هر شکستی (ffmpegِ قدیمی، JSON نامعتبر، ورودیِ بی‌صدا) → null → تک‌گذره با همان هدف.
    const measureLoudness = async () => {
      try {
        const out = await runFfmpegStderr([
          ...finalArgs,
          "-filter_complex",
          buildFinalAudioFilter({
            hasBgm, bgmVolume, delayMs, totalDurationSec, normalize: true, highpassHz,
            loudnorm: buildLoudnormFilter({ target: targetLufs, print: true }),
          }),
          "-map", "[a]",
          "-f", "null", "-",
        ]);
        return parseLoudnormStats(out);
      } catch (err) {
        console.warn("render: اندازه‌گیریِ بلندی شکست خورد، loudnorm تک‌گذره:", err.message.slice(0, 200));
        return null;
      }
    };
    try {
      if (wantNormalize) {
        const measured = await measureLoudness();
        if (measured) console.log(`render: بلندیِ قبل از نرمال‌سازی ${measured.I} LUFS → هدف ${targetLufs}`);
        await runFfmpeg(buildArgs(true, buildLoudnormFilter({ target: targetLufs, measured })));
      } else {
        await runFfmpeg(buildArgs(false));
      }
    } catch (err) {
      if (!wantNormalize) throw err;
      console.error("render: loudnorm شکست خورد، بدونِ نرمال‌سازی دوباره تلاش می‌شه:", err.message);
      await runFfmpeg(buildArgs(false));
    }

    // بررسیِ فایلِ نهایی: لاگِ بلندی + اصلاحِ گین اگه از هدف دور بود. هر خطایی اینجا
    // نباید رندرِ سالم رو خراب کنه.
    if (wantNormalize) {
      try {
        const stats = parseLoudnormStats(
          await runFfmpegStderr(["-i", outputPath, "-vn", "-af", buildLoudnormFilter({ target: targetLufs, print: true }), "-f", "null", "-"])
        );
        console.log(`render: بلندیِ نهایی ${stats ? stats.I : "نامشخص"} LUFS (هدف ${targetLufs})`);
        const fix = stats && buildCorrectionFilter({ measuredI: stats.I, target: targetLufs });
        if (fix) {
          const fixedPath = `${outputPath}.gain.mp4`;
          await runFfmpeg(["-y", "-i", outputPath, "-map", "0:v", "-map", "0:a", "-c:v", "copy", "-af", fix, "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", fixedPath]);
          await fsp.rename(fixedPath, outputPath);
          console.log("render: گینِ اصلاحی اعمال شد:", fix);
        }
      } catch (err) {
        console.warn("render: بررسی/اصلاحِ بلندی شکست خورد (نادیده):", err.message.slice(0, 200));
      }
    }

    // محاسبه مدت زمان نهایی — probeDurationSec همین پایین‌تر تو همین
    // فایل تعریف شده (hoisted)، نیازی به import (خودارجاعِ بی‌فایده و
    // بدونِ پسوند .js که زیرِ Node ESM خالص، مثلِ اجرای worker با
    // node، اصلاً resolve نمی‌شد) نبود.
    const durationSec = await probeDurationSec(outputPath);
    return { durationSec };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- checkRenderedVideo ----------
// ۲۰۲۶-۱۰-۰۱ — بعد از رندر، قبل از آپلود: ffmpeg یک‌بار کلِ فایل رو
// decode می‌کنه (volumedetect + blackdetect) و evaluateQuality نتیجه رو
// قضاوت می‌کنه. اگه خودِ ffmpeg اینجا تایم‌اوت/کرش کنه، چک رد می‌شه
// (null) — یک ابزارِ کنترلِ کیفیت نباید خودش باعثِ شکستِ تولید بشه.
async function checkRenderedVideo(filePath, { durationSec = 0 } = {}) {
  const stat = await fsp.stat(filePath).catch(() => null);
  const fileBytes = stat ? stat.size : 0;
  const stderr = await new Promise((resolve) => {
    const proc = spawn(
      ffmpegPath,
      ["-hide_banner", "-i", filePath, "-vf", "blackdetect=d=1:pic_th=0.98", "-af", "volumedetect", "-f", "null", "-"],
      { stdio: ["ignore", "ignore", "pipe"] }
    );
    let buf = "";
    proc.stderr.on("data", (d) => { buf += d.toString(); });
    const timer = setTimeout(() => { proc.kill("SIGKILL"); resolve(null); }, 180000);
    proc.on("close", () => { clearTimeout(timer); resolve(buf); });
    proc.on("error", () => { clearTimeout(timer); resolve(null); });
  });
  // خروجیِ بدونِ هیچ خطِ Stream یعنی خودِ ابزارِ چک کرش کرده، نه اینکه ویدیو
  // خراب باشه — نتیجه «نامعلوم»ه، نباید جلوی آپلود رو بگیره.
  if (stderr === null || !/Stream #/.test(stderr)) return null;
  return evaluateQuality(parseQualityOutput(stderr), { durationSec, fileBytes });
}

// ---------- probeDurationSec ----------

// فیکسِ ۲۰۲۶-۰۸-۳۰ — این تابع همیشه ۰ برمی‌گردوند، نه فقط تو سناریویِ خاصی:
// آرگومان‌هایی که پایین می‌ده (`-select_streams`, `-show_entries`,
// `-of`) مخصوصِ ffprobe ان، نه ffmpeg — و ffmpeg (که ffmpegPath واقعاً
// بهش اشاره می‌کنه، نه ffprobe) با خطایِ "Unrecognized option" ردشون
// می‌کنه، پس stdout همیشه خالی بوده و `parseFloat("") || 0` بی‌سروصدا ۰
// برمی‌گردونده. با تستِ مستقیم (نه فقط خوندنِ کد) تأیید شد. این یک باگِ
// از‌قبل‌موجود بود (نه چیزی از امروز)، ولی مستقیماً چک‌پوینتِ ۳ (که
// همین امروز، زودتر، اضافه شد) رو هم بی‌اثر می‌کرد — چون durationSec
// همیشه ۰ می‌شد، فاصله‌ش با audioDurationSec همیشه >۱۵٪ بود، یعنی
// چک‌پوینتِ ۳ داشت *هر* ویدیویی رو (نه فقط ویدیوهای واقعاً مشکل‌دار)
// پرچم می‌زد. فیکس: دقیقاً همون روشِ ثابت‌شده‌ی دیروز برایِ
// estimateAudioDurationSec — با خودِ ffmpeg (نه یک ffprobeِ فرضی)، از
// رویِ خطِ Duration تویِ stderr.
async function probeDurationSec(filePath) {
  const { stderr } = await import("child_process").then((cp) =>
    cp.spawnSync(ffmpegPath, ["-i", filePath], { encoding: "utf8" })
  );
  const match = (stderr || "").match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) return 0;
  const [, hh, mm, ss] = match;
  return Number(hh) * 3600 + Number(mm) * 60 + Number(ss);
}

// ---------- estimateAudioDurationSec ----------
//
// فیکسِ ۲۰۲۶-۰۸-۲۹ — طبق نقدِ Gemini رو یه ویدیوی واقعی که ثانیه‌ی ۲۲ وسطِ
// جمله قطع شده بود: مسیرِ Buffer قبلاً فرض می‌کرد صدا همیشه دقیقاً
// 128kbps هست (`input.length / 16000`) و طولش رو صرفاً از رویِ حجمِ
// فایل حدس می‌زد — بدونِ اینکه واقعاً به خودِ صدا نگاه کنه. اگه bitrate
// واقعیِ msedge-tts با این فرض یکی نبود (که هست — TTSهای غیررسمی معمولاً
// bitrate صدا رو مستند نمی‌کنن)، این تخمین اشتباه می‌شد. این
// audioDurationSec غلط مستقیماً کلِ تایمینگِ رندر رو می‌سازه
// (distributeDurations, mediaCount, caption/chapter sync)، و چون رندرِ
// نهایی از `-shortest` استفاده می‌کنه (videoRender.js)، یک تخمینِ کمتر
// از واقعیت باعث می‌شه کلِ خروجی — صدا هم همراهش — دقیقاً همون‌جا قطع
// بشه، وسطِ جمله، بدونِ هیچ خطا یا هشداری.
// الان به‌جای حدس زدن، واقعاً با ffprobe از خودِ بافرِ صدا اندازه گرفته
// می‌شه — دقیقاً همون ابزاری که probeDurationSec پایین‌تر رویِ ویدیوی
// نهایی استفاده می‌کنه، فقط این‌جا رویِ فایلِ صوتیِ موقت.
// ورودیِ متنی (رشته) دست‌نخورده موند — برای تخمینِ سبک و پیش از TTS
// (وقتی هنوز صدایی برای probe کردن وجود نداره) هنوز معتبره.
async function estimateAudioDurationSec(input, wpm = 150) {
  if (Buffer.isBuffer(input)) {
    const tmpPath = path.join(os.tmpdir(), `audio-probe-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`);
    try {
      await fsp.writeFile(tmpPath, input);
      // به‌جای فرض کردنِ یک باینریِ ffprobeِ جداگانه (که @ffmpeg-installer/
      // ffmpeg تضمینش نمی‌کنه، فقط خودِ ffmpeg رو نصب می‌کنه)، از خودِ
      // ffmpeg استفاده می‌کنیم: `ffmpeg -i <file>` بدونِ هیچ خروجی‌ای،
      // exit code غیرصفر می‌ده (طبیعیه، منتظرِ خروجی بوده) ولی طولِ فایل
      // رو تو stderr به‌صورتِ «Duration: HH:MM:SS.ss» چاپ می‌کنه — یک
      // روشِ استاندارد و همیشه در دسترس، چون فقط به همون باینریِ ffmpeg
      // نیاز داره که کلِ این پروژه از قبل بهش متکیه.
      const { stderr } = await import("child_process").then((cp) =>
        cp.spawnSync(ffmpegPath, ["-i", tmpPath], { encoding: "utf8" })
      );
      const match = (stderr || "").match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (match) {
        const [, hh, mm, ss] = match;
        const probed = Number(hh) * 3600 + Number(mm) * 60 + Number(ss);
        if (probed > 0) return probed;
      }
      console.warn("estimateAudioDurationSec: ffmpeg -i طولِ فایل رو تو stderr نداد، برگشت به تخمینِ حجمِ فایل (غیرقابل‌اعتماد)");
      return input.length / 16000;
    } catch (err) {
      console.warn("estimateAudioDurationSec: probe کردنِ صدا شکست خورد، برگشت به تخمینِ حجمِ فایل:", err.message);
      return input.length / 16000;
    } finally {
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
    }
  }
  // String text — لازم نیست probe بشه، برای تخمینِ سبکِ پیش‌از-TTS خوبه
  const words = input.trim().split(/\s+/).filter(Boolean).length;
  return (words / wpm) * 60;
}

// ---------- trimSilenceFromAudio (skip - not implemented fully) ----------

// ---------- trimSilenceFromAudio ----------
//
// فیکسِ ۲۰۲۶-۰۸-۳۰ — قبلاً placeholder بود (فقط فایل رو بدونِ تغییر کپی
// می‌کرد). الان واقعاً سکوتِ ابتدا/انتها رو می‌بره — دقیقاً همون چیزی که
// کامنتِ صدازننده‌ش تو pipeline.js همیشه ادعا می‌کرد («چند دهم ثانیه
// سکوتِ اضافه که gTTS/msedge-tts می‌ذاره»).
//
// عمداً از فیلترِ silenceremove استفاده نشده: تست با یک فایلِ صوتیِ
// واقعی (الگویِ سکوتِ دقیقاً مشخص) نشون داد stop_periods=-1 (برایِ بریدنِ
// سکوتِ انتهایی) سکوت‌هایِ *داخلی* رو هم می‌بره، نه فقط انتهایی — که
// دقیقاً همون چیزیه که این تابع نباید بکنه (تایمینگِ محاسبه‌شده‌ی
// downstream رو به‌هم می‌زنه). به‌جاش: با silencedetect نقطه‌ی شروع/پایانِ
// واقعیِ محتوا پیدا می‌شه، بعد با -ss/-to + کپیِ استریم (بدونِ ری‌اِنکود)
// فقط همون بازه بریده می‌شه — پیش‌بینی‌پذیرتر و تست‌شده.
async function detectContentBounds(inputPath, thresholdDb = -40) {
  const totalDuration = await probeDurationSec(inputPath);
  const { stderr } = await import("child_process").then((cp) =>
    cp.spawnSync(ffmpegPath, ["-i", inputPath, "-af", `silencedetect=noise=${thresholdDb}dB:d=0.05`, "-f", "null", "-"], {
      encoding: "utf8",
    })
  );
  const text = stderr || "";
  const starts = [...text.matchAll(/silence_start:\s*([\d.]+)/g)].map((m) => parseFloat(m[1]));
  const ends = [...text.matchAll(/silence_end:\s*([\d.]+)/g)].map((m) => parseFloat(m[1]));

  let trimStart = 0;
  let trimEnd = totalDuration;
  if (starts.length > 0 && starts[0] < 0.05) trimStart = ends[0];
  if (ends.length > 0 && ends[ends.length - 1] > totalDuration - 0.1) trimEnd = starts[starts.length - 1];
  // شبکه‌ی ایمنی: اگه به هر دلیلی (فایلِ کاملاً بی‌صدا، خطایِ پارس) نقطه‌ها
  // نامعتبر از آب دراومدن، اصلاً برش نمی‌زنیم.
  if (!(trimStart >= 0) || !(trimEnd > trimStart)) return { trimStart: 0, trimEnd: totalDuration };
  return { trimStart, trimEnd };
}

async function trimSilenceFromAudio(input, outputPath) {
  const returnBuffer = Buffer.isBuffer(input) && !outputPath;
  const tmpPath = path.join(os.tmpdir(), `audio-in-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`);
  const tmpOut = path.join(os.tmpdir(), `audio-trimmed-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`);

  try {
    if (Buffer.isBuffer(input)) {
      await fsp.writeFile(tmpPath, input);
    } else {
      await fsp.copyFile(input, tmpPath);
    }

    const { trimStart, trimEnd } = await detectContentBounds(tmpPath);
    const totalDuration = await probeDurationSec(tmpPath);
    // چیزیِ قابلِ‌توجهی برایِ بریدن نبود (کمتر از ۵۰ میلی‌ثانیه از هرکدوم) —
    // یک کپیِ ساده کافیه، نیازی به فراخوانیِ اضافه‌ی ffmpeg نیست.
    if (trimStart < 0.05 && trimEnd > totalDuration - 0.05) {
      await fsp.copyFile(tmpPath, tmpOut);
    } else {
      const args = ["-y", "-i", tmpPath, "-ss", String(trimStart)];
      if (trimEnd < totalDuration) args.push("-to", String(trimEnd));
      args.push("-c", "copy", tmpOut);
      await import("child_process").then((cp) => cp.spawnSync(ffmpegPath, args, { encoding: "utf8" }));
      // اگه به هر دلیلی خروجی ساخته نشد (خطایِ ffmpeg)، امن‌ترین کار
      // برگشتن به صدایِ اصلیِ بدونِ تریمه، نه شکستِ کلِ pipeline.
      if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
        await fsp.copyFile(tmpPath, tmpOut);
      }
    }

    if (returnBuffer) {
      return await fsp.readFile(tmpOut);
    }
    await fsp.copyFile(tmpOut, outputPath);
    return outputPath;
  } catch (err) {
    console.warn("trimSilenceFromAudio شکست خورد، صدایِ اصلیِ بدونِ تریم استفاده می‌شه:", err.message);
    if (returnBuffer) return Buffer.isBuffer(input) ? input : await fsp.readFile(input);
    if (!Buffer.isBuffer(input)) await fsp.copyFile(input, outputPath);
    else await fsp.writeFile(outputPath, input);
    return outputPath;
  } finally {
    await fsp.unlink(tmpPath).catch(() => {});
    await fsp.unlink(tmpOut).catch(() => {});
  }
}

// ---------- detectLongSilences ----------
//
// فیکسِ ۲۰۲۶-۰۸-۳۰ — قبلاً placeholder بود (همیشه آرایه‌ی خالی برمی‌گردوند).
// این تابع عمداً فقط *تشخیص* می‌ده، هیچ‌چیزی رو نمی‌بره — pipeline.js
// نتیجه‌ش رو فقط لاگ می‌کنه، چون بریدنِ سکوت‌هایِ داخلی تایمینگِ از‌قبل‌
// محاسبه‌شده‌ی caption/تصویر رو به‌هم می‌زنه (توضیحِ کاملش تو pipeline.js
// کنارِ محلِ فراخوانی هست).
async function detectLongSilences(input, thresholdDb = -40, minDurationSec = 1) {
  const tmpPath = path.join(os.tmpdir(), `audio-silence-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`);
  try {
    if (Buffer.isBuffer(input)) {
      await fsp.writeFile(tmpPath, input);
    } else if (typeof input === "string") {
      await fsp.copyFile(input, tmpPath);
    } else {
      return [];
    }

    const { stderr } = await import("child_process").then((cp) =>
      cp.spawnSync(ffmpegPath, ["-i", tmpPath, "-af", `silencedetect=noise=${thresholdDb}dB:d=0.2`, "-f", "null", "-"], {
        encoding: "utf8",
      })
    );
    const text = stderr || "";
    const starts = [...text.matchAll(/silence_start:\s*([\d.]+)/g)].map((m) => parseFloat(m[1]));
    const ends = [...text.matchAll(/silence_end:\s*([\d.]+)/g)].map((m) => parseFloat(m[1]));

    const gaps = [];
    for (let i = 0; i < Math.min(starts.length, ends.length); i++) {
      if (ends[i] - starts[i] >= minDurationSec) gaps.push({ start: starts[i], end: ends[i] });
    }
    return gaps;
  } catch (err) {
    console.warn("detectLongSilences شکست خورد (نادیده گرفته می‌شه):", err.message);
    return [];
  } finally {
    await fsp.unlink(tmpPath).catch(() => {});
  }
}

// ---------- probeHasAudioStream ----------

function probeHasAudioStream(filePath) {
  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, ["-i", filePath]);
    let stderrAll = "";
    proc.stderr.on("data", (chunk) => {
      stderrAll += chunk.toString();
    });
    proc.on("error", () => resolve(false));
    proc.on("close", () => resolve(/Stream #\d+:\d+.*Audio:/.test(stderrAll)));
  });
}

// ---------- renderVerticalShortFromSource ----------

export async function renderVerticalShortFromSource({
  sourceBuffer,
  startSec,
  durationSec,
  captionLines, // [{ text, startSec, endSec }]
  onStatus,
}) {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "short-"));
  try {
    const inputPath = path.join(tmpDir, "source.mp4");
    await fsp.writeFile(inputPath, sourceBuffer);
    const outputPath = path.join(tmpDir, "short_output.mp4");
    const fontPath = path.join(process.cwd(), "public", "fonts", "DejaVuSans-Bold.ttf");

    const W = 720;
    const H = 1280;
    const coverW = 900;
    const coverH = 1600;
    const smallW = Math.round(coverW / 4);
    const smallH = Math.round(coverH / 4);

    onStatus && onStatus("در حال کراپ به فرمت عمودی...");

    // بررسی وجود استریم صدا تو فایل منبع — اگه فایل ورودی صدا نداشته
    // باشه، ارجاع به `[0:a]` تو filter_complex کل رندر رو با خطا متوقف
    // می‌کنه؛ پس قبلش چک می‌کنیم و فقط در صورت وجود صدا، تریم/مپ صدا رو
    // به گراف اضافه می‌کنیم.
    const hasAudio = await probeHasAudioStream(inputPath);

    // هر خطِ زیرنویس با drawtext جدا + enable='between(t,start,end)' —
    // هرکدوم با یک fade کوتاه (alpha از طریق دو drawtext هم‌پوشان ساده‌سازی
    // نشده، بلکه از پارامتر alpha خطیِ خودِ drawtext در بازه‌ی کوتاه
    // شروع/پایان استفاده می‌کنیم) تا حس "متحرک" داشته باشه، نه فقط ظاهر/
    // ناپدید شدنِ ناگهانی.
    const FADE = 0.25;
    const { escapeDrawtextForShort } = await getMayaThumbnail();
    // فیکسِ ۲۰۲۶-۰۸-۲۲ — همون باگِ overflowِ زیرنویسِ رندرِ لانگ اینجا هم
    // بود (fontsize ثابت، بدونِ چکِ عرض) — از همون wrapCaptionText که
    // برای buildCaptionFilter نوشته شده استفاده می‌کنیم.
    const captionFilters = (captionLines || [])
      .map((line, i) => {
        const escaped = escapeDrawtextForShort(line.text);
        const wrappedText = wrapCaptionText(escaped, 44, W * 0.92).join("\n");
        const s = Math.max(0, line.startSec);
        const e = Math.max(s + 0.1, line.endSec);
        const alphaExpr =
          `if(lt(t,${s}),0,` +
          `if(lt(t,${(s + FADE).toFixed(2)}),(t-${s})/${FADE},` +
          `if(lt(t,${(e - FADE).toFixed(2)}),1,` +
          `if(lt(t,${e}),(${e}-t)/${FADE},0))))`;
        return (
          `drawtext=fontfile=${fontPath}:text='${wrappedText}':fontsize=44:fontcolor=white:` +
          `borderw=3:bordercolor=black@0.8:x=(w-text_w)/2:y=h-260:line_spacing=8:` +
          `enable='between(t,${s},${e})':alpha='${alphaExpr}'`
        );
      })
      .join(",");

    const filter =
      `[0:v]trim=start=${startSec.toFixed(2)}:duration=${durationSec.toFixed(2)},setpts=PTS-STARTPTS,` +
      `split=2[bg][fg];` +
      `[bg]scale=${coverW}:${coverH}:force_original_aspect_ratio=increase,crop=${coverW}:${coverH},` +
      `scale=${smallW}:${smallH},gblur=sigma=8,scale=${coverW}:${coverH}[bgblur];` +
      `[fg]scale=${coverW}:${coverH}:force_original_aspect_ratio=decrease[fgs];` +
      `[bgblur][fgs]overlay=(W-w)/2:(H-h)/2,scale=${W}:${H},format=yuv420p` +
      (captionFilters ? `,${captionFilters}` : "") +
      `[vout]` +
      // صدا هم باید دقیقاً همون بازه‌ی ویدیو رو ببره — وگرنه صدا از ابتدای
      // فایل منبع (یا نامنطبق با تصویر) پخش می‌شه.
      (hasAudio
        ? `;[0:a]atrim=start=${startSec.toFixed(2)}:duration=${durationSec.toFixed(2)},asetpts=PTS-STARTPTS[aout]`
        : "");

    const args = [
      "-i", inputPath,
      "-filter_complex", filter,
      "-map", "[vout]",
      ...(hasAudio ? ["-map", "[aout]"] : []),
      "-t", durationSec.toFixed(2),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-b:v", "2500k",
      ...(hasAudio ? ["-c:a", "aac", "-b:a", "128k"] : ["-an"]),
      "-y", outputPath,
    ];

    await runFfmpeg(args);

    const outputBuffer = await fsp.readFile(outputPath);
    return outputBuffer;
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- Exports ----------

export {
  renderVideo,
  checkRenderedVideo,
  probeDurationSec,
  estimateAudioDurationSec,
  trimSilenceFromAudio,
  detectLongSilences,
  pickBgmPath,
  getPickMayaPoseSync as pickMayaPose,
};

// Re-export from mayaThumbnail (will be loaded dynamically at runtime)
export async function getMayaThumbnailExports() {
  const { pickMayaPose, capThumbnailWords, buildMayaThumbnail, buildMayaThumbnailVariants, escapeDrawtextForShort } = await import("./mayaThumbnail.js");
  return { pickMayaPose, capThumbnailWords, buildMayaThumbnail, buildMayaThumbnailVariants, escapeDrawtextForShort };
}