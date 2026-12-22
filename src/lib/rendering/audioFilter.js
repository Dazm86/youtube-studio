// ۲۰۲۶-۱۰-۰۱ — ساختِ filter_complexِ مرحله‌ی نهاییِ صدا، جدا از renderVideo
// تا بدونِ نیاز به ffmpeg/node_modules قابلِ تست باشه.
//
// دو چیزِ جدید نسبت به قبل:
// ۱. loudnorm (هدف -16 LUFS) تا بلندیِ صدا بینِ همه‌ی ویدیوها یکسان باشه.
//    `aresample=44100` بعدش لازمه چون loudnorm خروجی رو تا 192kHz
//    upsample می‌کنه (رفتارِ شناخته‌شده‌ی این فیلتر).
// ۲. fade in/out رویِ BGM، تا موزیک ناگهانی شروع/قطع نشه.
// ۲۰۲۶-۱۲-۱۹ — highpassHz (پیش‌فرض ۰ = خاموش، پس خروجیِ قبلی بدونِ تغییره):
//    فیلترِ بالاگذرِ ملایم رویِ *روایت* (نه BGM) — لرزش/رومبلِ زیرِ ۸۰Hz که
//    TTSهایِ محلی (Kokoro) و میکسِ BGM گاهی دارن رو می‌بره، بدونِ این‌که
//    به وضوحِ صدا دست بزنه. highpass از قدیمی‌ترین نسخه‌هایِ ffmpeg هست.
// normalize=false → همون filterِ قدیمی (بدونِ loudnorm)، برایِ fallback اگه
// ffmpegِ دیپلوی‌شده (قدیمی) با loudnorm شکست بخوره.

const LOUDNORM = "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100";

// ۲۰۲۶-۱۲-۲۱ — loudnorm دو‌گذره. ویدیوی واقعی با loudnorm تک‌گذره (I=-16) روی
// ‎-20.5 LUFS‎ دراومد: تک‌گذره روی فایل‌هایِ کوتاه (شورت) خوب به هدف نمی‌رسه چون
// ضریبِ گین رو به‌صورتِ پویا و با تأخیر بالا می‌بره. روشِ درست: اول یک گذرِ اندازه‌گیری
// (print_format=json)، بعد گذرِ دوم با measured_* و linear=true → بلندیِ دقیق.
// هدفِ شورت‌ها ‎-14 LUFS‎ ـه (استانداردِ عملیِ یوتیوب/شورت)؛ AUDIO_TARGET_LUFS برنده‌ست.
export const DEFAULT_TARGET_LUFS = -14;

export function resolveTargetLufs(env = process.env) {
  const n = Number(env.AUDIO_TARGET_LUFS);
  return Number.isFinite(n) && n >= -24 && n <= -9 ? n : DEFAULT_TARGET_LUFS;
}

/** خروجیِ stderr یک اجرایِ loudnorm=print_format=json → آمارها یا null */
export function parseLoudnormStats(stderr) {
  const text = String(stderr || "");
  const start = text.lastIndexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  let j;
  try {
    j = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const stats = {
    I: num(j.input_i),
    TP: num(j.input_tp),
    LRA: num(j.input_lra),
    thresh: num(j.input_thresh),
    offset: num(j.target_offset),
  };
  // ورودیِ بی‌صدا ‎-inf‎ می‌ده → null (loudnorm دو‌گذره بی‌معناست)
  if (Object.values(stats).some((v) => v === null)) return null;
  if (stats.I < -70) return null;
  return stats;
}

/** رشته‌ی فیلتر. بدونِ measured → تک‌گذره؛ با measured → دوگذره‌ی خطی. */
export function buildLoudnormFilter({ target = DEFAULT_TARGET_LUFS, measured = null, print = false } = {}) {
  let f = `loudnorm=I=${target}:TP=-1.5:LRA=11`;
  if (measured) {
    f +=
      `:measured_I=${measured.I}:measured_TP=${measured.TP}:measured_LRA=${measured.LRA}` +
      `:measured_thresh=${measured.thresh}:offset=${measured.offset}:linear=true`;
  }
  if (print) f += ":print_format=json";
  return f;
}

// ۲۰۲۶-۱۲-۲۱ — تورِ ایمنی: ویدیوی واقعی حتی با loudnorm ‎-21.3 LUFS‎ دراومد (علتش از
// بیرون معلوم نشد). پس بعد از رندر، فایلِ نهایی اندازه گرفته می‌شه و اگه بیش از
// tolerance از هدف دور بود، یک گذرِ سریعِ فقط‌صدا با گینِ ثابت + limiter اصلاحش می‌کنه.
// null = نیازی به اصلاح نیست / اندازه‌ی نامعتبر. گین به ±۱۵dB محدوده.
export function buildCorrectionFilter({ measuredI, target = DEFAULT_TARGET_LUFS, tolerance = 1.5 } = {}) {
  if (!Number.isFinite(measuredI) || measuredI < -60) return null;
  const delta = target - measuredI;
  if (Math.abs(delta) <= tolerance) return null;
  const gain = Math.max(-15, Math.min(15, delta));
  // limit=0.84 ≈ ‎-1.5dBFS؛ level=false تا alimiter خودش دوباره نرمال نکنه
  return `volume=${gain.toFixed(2)}dB,alimiter=limit=0.84:level=false,aresample=44100`;
}

export function buildFinalAudioFilter({
  loudnorm = null, // رشته‌ی کاملِ فیلتر (بدونِ aresample) — پیش‌فرض: همون تک‌گذره‌ی ‎-16‎ِ قبلی
  hasBgm = false,
  bgmVolume = 0.12,
  delayMs = 0,
  totalDurationSec = 0,
  normalize = true,
  fadeInSec = 2,
  fadeOutSec = 3,
  highpassHz = 0,
} = {}) {
  const NORM = loudnorm ? `${loudnorm},aresample=44100` : LOUDNORM;
  const tail = normalize ? `,${NORM}` : "";
  const hp = highpassHz > 0 ? `highpass=f=${Math.round(highpassHz)}` : null;
  const narr = [hp, delayMs > 0 ? `adelay=${delayMs}|${delayMs}` : null].filter(Boolean).join(",") || null;

  if (!hasBgm) {
    const chain = [narr, normalize ? NORM : null].filter(Boolean).join(",");
    return `[1:a]${chain || "anull"}[a]`;
  }

  let bgm = `volume=${bgmVolume}`;
  if (fadeInSec > 0) bgm += `,afade=t=in:st=0:d=${fadeInSec}`;
  // fade-out فقط وقتی مدتِ کل معلومه و از fade-in+fade-out بلندتره
  if (fadeOutSec > 0 && totalDurationSec > fadeInSec + fadeOutSec + 1) {
    const st = (totalDurationSec - fadeOutSec).toFixed(2);
    bgm += `,afade=t=out:st=${st}:d=${fadeOutSec}`;
  }

  const narrLabel = narr ? `[1:a]${narr}[narr];` : "";
  const narrRef = narr ? "[narr]" : "[1:a]";
  return `${narrLabel}[2:a]${bgm}[bgm];${narrRef}[bgm]amix=inputs=2:duration=first${tail}[a]`;
}
