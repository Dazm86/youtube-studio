// src/lib/rendering/captions.js
//
// ۲۰۲۶-۱۲-۱۹ — منطقِ خالصِ زیرنویس (بدونِ هیچ import، قابلِ تست با node ساده):
//  • اندازه‌گیریِ عرضِ متن و wrap (قبلاً داخلِ rendering/index.js بود؛ همون
//    کد، فقط این‌جا منتقل شد تا هم رندر هم تست ازش استفاده کنن)
//  • شکستنِ متنِ هر سگمنت به «صفحه‌هایِ حداکثر ۲ خطی» — قبلاً یک جمله‌ی
//    بلند ۴-۵ خط می‌شد و نیمِ قاب رو می‌پوشوند
//  • برجسته‌کردنِ کلمه‌ی در حالِ گفته‌شدن (word-by-word highlight) با فایلِ ASS
//    و فیلترِ `ass` (libass). چرا ASS و نه drawtextِ جدا برایِ هر کلمه: drawtext
//    خطِ پایه (baseline) رو بر اساسِ بلندترین گلیفِ *همون رشته* می‌چینه، پس
//    کلمه‌ی تکی («in») با خطِ کامل («Breathe in slowly») چند پیکسل اختلافِ
//    عمودی پیدا می‌کنه. libass کلِ خط رو یک‌جا لی‌اوت می‌کنه و فقط رنگِ یک
//    کلمه رو عوض می‌کنه — هم‌ترازیِ دقیقِ تضمین‌شده.

// عرضِ هر کاراکتر از خودِ فونتِ پروژه (DejaVuSans-Bold.ttf) با PIL استخراج و
// تأیید شده (خطای کمتر از ۰.۰۵٪). واحد: ۱۰۰۰ یونیت = یک em.
export const CHAR_WIDTHS_PER_1000EM = {
  " ": 348, "!": 456, '"': 521, "#": 838, $: 696, "%": 1002, "&": 872, "'": 306,
  "(": 457, ")": 457, "*": 523, "+": 838, ",": 380, "-": 415, ".": 380, "/": 365,
  0: 696, 1: 696, 2: 696, 3: 696, 4: 696, 5: 696, 6: 696, 7: 696, 8: 696, 9: 696,
  ":": 400, ";": 400, "<": 838, "=": 838, ">": 838, "?": 580, "@": 1000,
  A: 774, B: 762, C: 734, D: 830, E: 683, F: 683, G: 821, H: 837, I: 372, J: 372,
  K: 775, L: 637, M: 995, N: 837, O: 850, P: 733, Q: 850, R: 770, S: 720, T: 682,
  U: 812, V: 774, W: 1103, X: 771, Y: 724, Z: 725,
  "[": 457, "\\": 365, "]": 457, "^": 838, _: 500, "`": 500,
  a: 675, b: 716, c: 593, d: 716, e: 678, f: 435, g: 716, h: 712, i: 343, j: 343,
  k: 665, l: 343, m: 1042, n: 712, o: 687, p: 716, q: 716, r: 493, s: 595, t: 478,
  u: 712, v: 652, w: 924, x: 645, y: 652, z: 582,
  "{": 712, "|": 365, "}": 712, "~": 838,
  "\u2018": 380, "\u2019": 380, "\u201c": 657, "\u201d": 657, "\u2014": 1000,
  "\u2013": 500, "\u2026": 1000,
};
export const DEFAULT_CHAR_WIDTH_PER_1000EM = 700;

export function measureTextWidthPx(text, fontsize) {
  let units = 0;
  for (const ch of text) {
    units += CHAR_WIDTHS_PER_1000EM[ch] ?? DEFAULT_CHAR_WIDTH_PER_1000EM;
  }
  return (units * fontsize) / 1000;
}

// wrap حریصانه روی یک رشته (همون رفتارِ قبلی؛ برایِ مسیرِ fallback و Shorts)
export function wrapCaptionText(text, fontsize, maxWidthPx) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines = [];
  let currentLine = words[0];
  for (let i = 1; i < words.length; i++) {
    const candidate = `${currentLine} ${words[i]}`;
    if (measureTextWidthPx(candidate, fontsize) <= maxWidthPx) {
      currentLine = candidate;
    } else {
      lines.push(currentLine);
      currentLine = words[i];
    }
  }
  lines.push(currentLine);
  return lines;
}

// wrap روی آرایه‌ی کلمه — خروجی: خط‌ها، هر خط = آرایه‌ی اندیسِ کلمه‌ها
export function wrapWordIndexes(words, fontsize, maxWidthPx) {
  const lines = [];
  let current = [];
  let currentText = "";
  for (let i = 0; i < words.length; i++) {
    const candidate = currentText ? `${currentText} ${words[i]}` : words[i];
    if (current.length > 0 && measureTextWidthPx(candidate, fontsize) > maxWidthPx) {
      lines.push(current);
      current = [i];
      currentText = words[i];
    } else {
      current.push(i);
      currentText = candidate;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines;
}

// خط‌هایِ یک «صفحه» رو متعادل می‌کنه: همون تعدادِ خط، ولی کوتاه‌ترین عرضی که
// هنوز جا می‌شه — به‌جایِ «خطِ اول پُر، خطِ دومِ فقط یک کلمه» (widow).
// words: آرایه‌ی متنِ کلمه‌ها (برایِ اندازه‌گیری)، idxs: اندیسِ کلمه‌هایِ این صفحه.
export function balanceWrap(words, idxs, fontsize, maxWidthPx, lineCount) {
  const sub = idxs.map((i) => words[i]);
  if (lineCount <= 1 || sub.length <= 1) return [idxs.slice()];
  const longest = Math.max(...sub.map((w) => measureTextWidthPx(w, fontsize)));
  let lo = longest;
  let hi = maxWidthPx;
  let best = null;
  for (let k = 0; k < 24; k++) {
    const mid = (lo + hi) / 2;
    const lines = wrapWordIndexes(sub, fontsize, mid);
    if (lines.length <= lineCount) {
      best = lines;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  if (!best) best = wrapWordIndexes(sub, fontsize, maxWidthPx);
  return best.map((line) => line.map((j) => idxs[j]));
}

// وزنِ زمانیِ هر کلمه: بلندتر = بیشتر طول می‌کشه؛ بعدِ ویرگول/نقطه مکثِ
// کوتاه/بلند. فقط برایِ تقسیمِ زمانِ *داخلِ* یک جمله/سگمنت وقتی زمانِ دقیقِ
// کلمه نداریم.
export function wordWeight(word) {
  const letters = String(word).replace(/[^\p{L}\p{N}]/gu, "").length;
  let w = Math.max(letters, 1) + 1.5;
  if (/[.!?…]["'”’)]*$/.test(word)) w += 5;
  else if (/[,;:—–-]["'”’)]*$/.test(word)) w += 2.5;
  return w;
}

// زمانِ تخمینیِ کلمه‌ها در بازه‌ی [startSec, endSec]
export function estimateWordTimes(words, startSec, endSec) {
  const weights = words.map(wordWeight);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const span = Math.max(0, endSec - startSec);
  let cursor = startSec;
  return words.map((text, i) => {
    const start = cursor;
    cursor += (span * weights[i]) / total;
    return { text, start, end: i === words.length - 1 ? endSec : cursor };
  });
}

// زمان‌ها رو به بازه‌ی [0, durationSec] می‌بره و یکنوا می‌کنه (start نزولی نمی‌شه)
export function normalizeWordTimes(words, durationSec) {
  let prevStart = 0;
  return words.map((w) => {
    let start = Number.isFinite(w.start) ? w.start : prevStart;
    start = Math.min(Math.max(start, prevStart, 0), durationSec);
    let end = Number.isFinite(w.end) ? w.end : start;
    end = Math.min(Math.max(end, start), durationSec);
    prevStart = start;
    return { text: w.text, start, end };
  });
}

// ---------- ASS ----------

// libass اندازه‌ی فونت رو بر حسبِ «ارتفاعِ سلول» (ascent+descent) می‌گیره، نه em
// (برعکسِ drawtext). برایِ DejaVu Sans Bold: ascent+descent ≈ ۱.۱۶۴ em. این ضریب
// با رندرِ واقعی کالیبره شد (tests/render-quality.test.mjs عرضِ پیکسلی رو چک می‌کنه).
export const ASS_FONT_SCALE = 1.164;
export const HIGHLIGHT_COLOR_BGR = "00D7FF"; // طلاییِ گرم (BBGGRR)

function assTime(sec) {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}

function assEscape(word) {
  // { } یعنی بلاکِ override؛ \ یعنی escape — هیچ‌کدوم تو متنِ روایت معنی ندارن
  return String(word).replace(/[{}\\]/g, "").replace(/[\r\n]+/g, " ");
}

/**
 * یک فایلِ ASS کامل برایِ یک سگمنت می‌سازه (زمان‌ها نسبی به ابتدای سگمنت).
 * - words: [{ text, start, end }] — زمانِ تکِ‌تکِ کلمه‌ها (ثانیه، نسبی)
 * - هر «صفحه» حداکثر maxLines خطه؛ هر کلمه یک Dialogue (کلِ صفحه با همون
 *   لی‌اوت، فقط رنگِ کلمه‌ی جاری فرق می‌کنه)، پشتِ‌سرِ‌هم و بدونِ فاصله.
 * برمی‌گردونه: { ass, pages } یا null اگه کلمه‌ای نیست.
 */
export function buildCaptionAss({
  words,
  durationSec,
  videoW,
  videoH,
  fontsize,
  fontFamily = "DejaVu Sans",
  maxLines = 2,
  maxWidthRatio = 0.92,
}) {
  const clean = (words || []).filter((w) => w && String(w.text).trim());
  if (clean.length === 0 || !(durationSec > 0)) return null;

  const timed = normalizeWordTimes(
    clean.map((w) => ({ ...w, text: String(w.text).trim() })),
    durationSec
  );
  const texts = timed.map((w) => assEscape(w.text));
  const maxW = videoW * maxWidthRatio;
  const lines = wrapWordIndexes(texts, fontsize, maxW);

  const pages = [];
  for (let i = 0; i < lines.length; i += maxLines) {
    const group = lines.slice(i, i + maxLines);
    // هر صفحه جدا متعادل می‌شه (فقط وقتی بیش از یک خط داره)
    pages.push(group.length > 1 ? balanceWrap(texts, group.flat(), fontsize, maxW, group.length) : group);
  }

  // ۲۰۲۶-۱۲-۲۱ — عمودی (شورت): ~۲۰٪ پایینِ صفحه زیرِ عنوان/نامِ کانال/دکمه‌هایِ
  // یوتیوبه و زیرنویس رو می‌پوشونه → حاشیه‌ی پایین ۲۲٪ (قبلاً ۸٪ و تو ویدیوی واقعی
  // ~۸۶٪ ارتفاع). افقی همون ۸٪. CAPTION_MARGIN_PCT (۲ تا ۴۰) برنده‌ست.
  const envPct = Number(process.env.CAPTION_MARGIN_PCT);
  const pct = Number.isFinite(envPct) && envPct >= 2 && envPct <= 40 ? envPct / 100 : videoH > videoW ? 0.22 : 0.08;
  const marginV = Math.round(videoH * pct);
  const marginLR = Math.round(videoW * 0.04);
  const assSize = Math.round(fontsize * ASS_FONT_SCALE);
  const outline = Math.max(2, Math.round(fontsize / 16));

  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${videoW}`,
    `PlayResY: ${videoH}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Cap,${fontFamily},${assSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},0,2,${marginLR},${marginLR},${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const events = [];
  const MIN_EVENT = 0.04;
  pages.forEach((pageLines, pIdx) => {
    const idxs = pageLines.flat();
    const first = idxs[0];
    const pageStart = pIdx === 0 ? 0 : timed[first].start;
    const nextPageFirst = pages[pIdx + 1] ? pages[pIdx + 1][0][0] : null;
    const pageEnd = nextPageFirst == null ? durationSec : timed[nextPageFirst].start;

    idxs.forEach((wi, k) => {
      const evStart = k === 0 ? pageStart : timed[wi].start;
      const evEnd = k === idxs.length - 1 ? pageEnd : timed[idxs[k + 1]].start;
      const start = Math.max(evStart, 0);
      if (start >= durationSec - 0.005) return; // کلمه‌ای که زمانش از پایانِ سگمنت رد شده
      const end = Math.max(evEnd, start + MIN_EVENT);

      const text = pageLines
        .map((line) =>
          line
            .map((i) => (i === wi ? `{\\1c&H${HIGHLIGHT_COLOR_BGR}&}${texts[i]}{\\r}` : texts[i]))
            .join(" ")
        )
        .join("\\N");
      events.push(`Dialogue: 0,${assTime(start)},${assTime(Math.min(end, durationSec + 0.5))},Cap,,0,0,0,,${text}`);
    });
  });

  return { ass: [...header, ...events, ""].join("\n"), pages: pages.length };
}
