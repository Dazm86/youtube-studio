// src/lib/rendering/videoQuality.js
//
// ۲۰۲۶-۱۲-۱۹ — تنظیماتِ کیفیتِ ویدیو، جدا از renderVideo تا بدونِ ffmpeg و
// node_modules قابلِ تست باشن (همه‌شون توابعِ خالصِ ورودی=env → خروجی=رشته/آبجکت).
//
// اصلِ طراحی: هیچ‌کدوم از این‌ها نباید رندر رو *بشکنه*. ffmpegِ باندل‌شده
// (@ffmpeg-installer/ffmpeg) قدیمیه و این‌جا تست نمی‌شه؛ پس renderVideo هر
// قابلیت رو با fallback صدا می‌زنه (گرافِ پیشرفته → بدونِ زیرنویسِ ASS →
// گرافِ قدیمیِ کاملاً بدونِ تغییر). کلیدهایِ خاموش‌کردنِ اضطراری:
//   VIDEO_ENHANCE=off      همه‌ی بهبودها (گرید، کراس‌فید، زیرنویسِ ASS) خاموش
//   VIDEO_GRADE=off        فقط گریدِ رنگ
//   VIDEO_CROSSFADE_SEC=0  فقط کراس‌فید
//   VIDEO_CAPTIONS=legacy  فقط زیرنویسِ ASS (برگشت به drawtext)
//   VIDEO_CRF / VIDEO_PRESET  کیفیت/سرعتِ انکودِ x264

const VALID_PRESETS = new Set([
  "ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow",
]);

function isOff(value) {
  return /^(0|off|false|no|legacy)$/i.test(String(value ?? "").trim());
}

/**
 * CRF و presetِ انکودِ سگمنت‌ها.
 * - روی worker (GitHub Actions: رمِ زیاد، زمانِ کم‌اهمیت): crf 20 + preset fast
 * - جای دیگه (Render: ۵۱۲MB رم؛ کلِ فایلِ خروجی تو حافظه خونده می‌شه): همون
 *   رفتارِ قبلی (crf پیش‌فرضِ x264 = ۲۳، veryfast) تا حجمِ فایل/رم بالا نره
 * - VIDEO_CRF / VIDEO_PRESET همیشه برنده‌ن (CRF معتبر: ۱۴ تا ۳۲)
 * crf=null یعنی «آرگومانِ -crf رو نده» (= پیش‌فرضِ x264)
 */
export function resolveEncoderSettings(env = process.env) {
  const onWorker = env.GITHUB_ACTIONS === "true";
  let crf = onWorker ? 20 : null;
  let preset = onWorker ? "fast" : "veryfast";

  const wantedCrf = Number(env.VIDEO_CRF);
  if (String(env.VIDEO_CRF ?? "").trim() !== "" && Number.isFinite(wantedCrf) && wantedCrf >= 14 && wantedCrf <= 32) {
    crf = Math.round(wantedCrf);
  }
  const wantedPreset = String(env.VIDEO_PRESET || "").trim().toLowerCase();
  if (VALID_PRESETS.has(wantedPreset)) preset = wantedPreset;

  return { crf, preset };
}

export function buildX264Args({ crf, preset }) {
  const args = ["-c:v", "libx264", "-preset", preset];
  if (crf != null) args.push("-crf", String(crf));
  args.push("-pix_fmt", "yuv420p");
  return args;
}

/**
 * کدوم بهبودها روشنن؟
 * xfadeSec: مدتِ کراس‌فید بینِ سگمنت‌ها (۰ = خاموش). پیش‌فرض ۰.۳۵ ثانیه.
 */
export function resolveEnhanceFlags(env = process.env) {
  if (isOff(env.VIDEO_ENHANCE)) return { ass: false, grade: false, xfadeSec: 0 };
  let xfadeSec = 0.35;
  if (String(env.VIDEO_CROSSFADE_SEC ?? "").trim() !== "") {
    const v = Number(env.VIDEO_CROSSFADE_SEC);
    xfadeSec = Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : 0.35;
  }
  return {
    ass: !isOff(env.VIDEO_CAPTIONS),
    grade: !isOff(env.VIDEO_GRADE),
    xfadeSec,
  };
}

/**
 * گریدِ رنگیِ ملایم و یکسان رویِ پس‌زمینه (قبل از زیرنویس): فوتیج‌هایِ Pexels/
 * Pixabay از منابعِ مختلفن و هر کدوم کنتراست/اشباعِ متفاوتی دارن؛ این یک
 * «قابِ یکدست» می‌سازه. فقط eq (روی yuv مستقیم، ارزان و از قدیمی‌ترین ffmpeg
 * موجوده) — عمداً ملایم تا هیچ تصویری خراب نشه.
 */
export function buildGradeFilter() {
  // ۲۰۲۶-۱۲-۲۱ — curves: نرم‌کردنِ نورهایِ خیلی روشن (سفیدِ ۱۰۰٪ → ۸۸٪) تا فلشِ سفیدِ
  // ناگهانی (کفِ موج، ثانیه‌ی ۲۸ یک ویدیوی واقعی) چشم رو نزنه. تا ۶۰٪ روشنایی دست‌نخورده.
  return "eq=contrast=1.05:saturation=0.93:gamma=0.98,curves=all='0/0 0.6/0.6 1/0.88'";
}

// مسیری که بدونِ escape تو filtergraph امنه (لینوکس: tmpdir/cwd معمولی)
export function isFilterSafePath(p) {
  return typeof p === "string" && /^[A-Za-z0-9_\-./ @+]+$/.test(p) && !p.includes("..");
}

/**
 * گرافِ یک سگمنت رو از تکه‌ها می‌چینه. همه‌ی ورودی‌ها رشته‌ی آماده‌ن؛ این تابع
 * فقط برچسب‌ها (labels) رو درست به هم وصل می‌کنه — بخشی که اشتباهش پنهان می‌مونه.
 *
 * - baseFilter:  "[0:v]…[v0]"  (خروجیِ buildScaleFilter / buildKenBurnsFilter)
 * - gradeFilter: رشته یا null
 * - snapshot:    { threshold } یا null  → خروجیِ [snap] (آخرین فریمِ پس‌زمینه)
 * - crossfade:   { inputIndex, sec } یا null → محوشدنِ فریمِ آخرِ سگمنتِ قبل
 * - captionFn:   (inLabel) => "[in]…[v1]"
 * - mayaFilter:  رشته‌ی "[v1]…[v2]" یا null
 * خروجی: { filter, videoLabel, snapLabel }
 */
export function composeSegmentGraph({ baseFilter, gradeFilter, snapshot, crossfade, captionFn, mayaFilter }) {
  const parts = [baseFilter];
  let cur = "v0";

  if (gradeFilter) {
    parts.push(`[${cur}]${gradeFilter}[vg]`);
    cur = "vg";
  }

  let snapLabel = null;
  if (snapshot) {
    const thr = Math.max(0, snapshot.threshold).toFixed(3);
    parts.push(`[${cur}]split=2[bgmain][bgsnap]`);
    parts.push(`[bgsnap]select='gte(t,${thr})'[snap]`);
    cur = "bgmain";
    snapLabel = "snap";
  }

  if (crossfade) {
    // فریمِ آخرِ سگمنتِ قبل (JPEG) رو شفاف‌شونده روی شروعِ این سگمنت می‌ذاریم.
    // eof_action=pass: بعد از تمومِ ورودیِ کوتاهِ کراس‌فید، ویدیو بدونِ اورلی ادامه می‌ده.
    parts.push(`[${crossfade.inputIndex}:v]format=yuva420p,fade=t=out:st=0:d=${crossfade.sec.toFixed(3)}:alpha=1[xprev]`);
    parts.push(`[${cur}][xprev]overlay=0:0:eof_action=pass[vx]`);
    cur = "vx";
  }

  parts.push(captionFn(cur)); // → [v1]
  if (mayaFilter) parts.push(mayaFilter); // → [v2]

  return {
    filter: parts.join(";"),
    videoLabel: mayaFilter ? "v2" : "v1",
    snapLabel,
  };
}

/**
 * «پله»هایِ تلاش برایِ یک سگمنت: اول همه‌ی قابلیت‌هایِ روشن، بعد زیرمجموعه‌هایِ
 * کوچک‌تر (اول تعدادِ قابلیتِ بیشتر)، و آخرش «هیچ‌کدوم» = گرافِ قدیمی.
 * وقتی ffmpegِ دیپلوی‌شده فقط *یکی* از فیلترها رو نمی‌شناسه (مثلاً libass نداره)
 * نتیجه این می‌شه که فقط همون قابلیت خاموش بشه، نه همه.
 * ترتیبِ ترجیحِ حذف (مشکوک‌ترین اول): ass، بعد xfade (select/fade alpha)، بعد grade (eq).
 * state: { ass, grade, xfade } (boolean). خروجی: آرایه‌ایِ از همین شکل.
 */
export function buildFeatureTiers(state) {
  const names = ["ass", "xfade", "grade"].filter((n) => state[n]);
  const dropWeight = { ass: 1, xfade: 2, grade: 4 };
  const combos = [];
  for (let mask = 0; mask < 1 << names.length; mask++) {
    const keep = names.filter((_, i) => mask & (1 << i));
    const dropped = names.filter((n) => !keep.includes(n));
    combos.push({
      keep,
      count: keep.length,
      cost: dropped.reduce((a, n) => a + dropWeight[n], 0),
    });
  }
  combos.sort((a, b) => b.count - a.count || a.cost - b.cost);
  return combos.map(({ keep }) => ({
    ass: keep.includes("ass"),
    xfade: keep.includes("xfade"),
    grade: keep.includes("grade"),
  }));
}
