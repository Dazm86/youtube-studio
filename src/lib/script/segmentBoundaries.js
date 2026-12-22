// src/lib/script/segmentBoundaries.js — مرزِ بخش‌هایِ رسانه/زیرنویس (خالص)
//
// ۲۰۲۶-۱۲-۲۱ — بررسیِ یک شورتِ واقعی: چون script به بخش‌هایِ هم‌اندازه (به تعدادِ
// کلمه) تقسیم می‌شد، زیرنویس/صحنه وسطِ عبارت می‌شکست و با کلمه‌ی معلق تموم
// می‌شد («…Here's the» | «What's…»، «…tension melt. I» | «used to skip…»).
// حالا هر مرز تا ±window کلمه جابه‌جا می‌شه تا (۱) بعد از نقطه‌گذاری بیفته
// (جمله > ویرگول)، (۲) بخش با کلمه‌ی ربطی/ضمیر («the, and, I, what's…») تموم نشه.
// تعدادِ بخش‌ها و حداقل اندازه‌شون ثابته؛ هر شکستی → همون مرزهایِ هم‌اندازه‌ی قبلی.

const DANGLING = new Set([
  "a", "an", "the", "and", "or", "but", "so", "to", "of", "in", "on", "at", "for", "with", "from",
  "by", "as", "if", "that", "than", "then", "because", "while", "when", "where", "which", "who",
  "i", "i'm", "i've", "i'd", "i'll", "you", "you're", "you'll", "you've", "your", "we", "we're",
  "my", "our", "his", "her", "their", "it", "it's", "its", "this", "these", "those",
  "what", "what's", "here's", "there's", "that's", "how", "why", "is", "are", "was", "be", "not",
  "no", "can", "will", "just", "into", "about", "like",
]);

function bareWord(w) {
  return String(w || "").toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "").replace(/’/g, "'");
}

/** امتیازِ «خوب بودنِ» قطع شدن درست بعد از words[p-1] (p = اولین کلمه‌ی بخشِ بعد) */
export function boundaryScore(words, p) {
  const prev = String(words[p - 1] ?? "");
  let s = 0;
  if (/[.!?…]["')\]]*$/.test(prev)) return 3; // پایانِ جمله: کلمه‌ی آخر هرچی باشه معلق نیست («…breath in.»)
  if (/[,;:—–-]["')\]]*$/.test(prev)) return 2;
  return DANGLING.has(bareWord(prev)) ? -3 : 0;
}

/**
 * شروعِ هر بخش (آرایه‌ی طولِ count، اولی 0). بدونِ snapping همون تقسیمِ
 * هم‌اندازه‌ی قبلی: شروعِ بخشِ b = کوچک‌ترین w با floor(w/n*count) === b.
 */
export function computeSegmentStarts(words, count, { window = 3 } = {}) {
  const n = words.length;
  const base = new Array(count).fill(-1);
  for (let w = 0; w < n; w++) {
    let b = Math.floor((w / n) * count);
    if (b >= count) b = count - 1;
    if (base[b] === -1) base[b] = w;
  }
  if (count < 2 || base.some((v) => v === -1)) return base;

  const perSeg = n / count;
  const minWords = perSeg >= 6 ? 3 : 1;
  const starts = [0];
  for (let b = 1; b < count; b++) {
    const lo = Math.max(base[b] - window, starts[b - 1] + minWords);
    const hi = Math.min(base[b] + window, n - (count - b) * minWords);
    let best = Math.min(Math.max(base[b], lo), Math.max(lo, hi));
    if (hi >= lo) {
      let bestScore = -Infinity;
      for (let p = lo; p <= hi; p++) {
        const sc = boundaryScore(words, p) - 0.5 * Math.abs(p - base[b]);
        if (sc > bestScore + 1e-9) {
          bestScore = sc;
          best = p;
        }
      }
    }
    starts.push(best);
  }
  // اعتبارسنجی: اکیداً صعودی و هر بخش ≥ ۱ کلمه، وگرنه برگرد به مرزهایِ ساده
  for (let b = 1; b < count; b++) if (!(starts[b] > starts[b - 1]) || starts[b] >= n) return base;
  return starts;
}

/** از starts → [first,last] هر بخش */
export function rangesFromStarts(starts, n) {
  return starts.map((s, b) => [s, (b + 1 < starts.length ? starts[b + 1] : n) - 1]);
}
