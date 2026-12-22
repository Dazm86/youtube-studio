// src/lib/script/alignTimings.js
//
// ۲۰۲۶-۱۲-۱۹ — تبدیلِ «زمانِ دقیقِ هر جمله از Kokoro» به زمانِ هر کلمه‌ی
// اسکریپت و بخش‌بندیِ رسانه. منطقِ خالص، بدونِ import (قابلِ تست با node).
//
// چرا: قبلاً زمانِ هر بخش فقط از روی سهمِ کلمه‌ها از کلِ طولِ صدا حدس زده
// می‌شد (distributeDurations) — تو یک ویدیوی ۱۰ دقیقه‌ای، مکث‌هایِ نابرابر
// باعث می‌شد زیرنویس چند ثانیه از صدا جدا بیفته. Kokoro جمله‌به‌جمله صدا
// می‌سازه، پس طولِ واقعیِ هر جمله رو داریم؛ فقط داخلِ جمله حدس می‌زنیم.

import { computeSegmentStarts, rangesFromStarts } from "./segmentBoundaries.js";
export function tokenize(text) {
  return String(text || "").split(/\s+/).filter(Boolean);
}

function weight(token) {
  const core = token.replace(/[^\p{L}\p{N}]/gu, "");
  let letters = core.length;
  // حرفِ تنهایِ بزرگ (مخففِ حرف‌به‌حرف: «A D H D») هر حرف تقریباً هم‌ارزِ یک
  // کلمه‌ی سه‌حرفیه؛ «A» و «I» کلمه‌ی کوتاهِ معمولی‌ان و تغییری نمی‌کنن.
  if (letters === 1 && /[B-HJ-Z]/.test(core)) letters = 3;
  let w = Math.max(letters, 1) + 1.5;
  if (/[.!?…]["'”’)]*$/.test(token)) w += 5;
  else if (/[,;:—–-]["'”’)]*$/.test(token)) w += 2.5;
  return w;
}

/**
 * زمانِ هر کلمه‌ی اسکریپت.
 * @param {string[]} scriptWords  کلماتِ اسکریپت (split روی فاصله)
 * @param {{text:string,startSec:number,endSec:number}[]} chunks  جمله‌هایی که واقعاً خونده شدن (متنِ *خوانده‌شده*، بعد از دیکشنریِ تلفظ)
 * @param {number[]} spokenCounts  برایِ هر کلمه‌ی اسکریپت، چند توکن خونده شده (ADHD -> «A D H D» = ۴)
 * @returns {{start:number,end:number}[]|null}  null = نتونستیم هم‌ترازشون کنیم (مثلاً splitter متن رو تغییر داده)
 */
export function alignWordTimes(scriptWords, chunks, spokenCounts) {
  if (!Array.isArray(scriptWords) || scriptWords.length === 0) return null;
  if (!Array.isArray(chunks) || chunks.length === 0) return null;
  if (!Array.isArray(spokenCounts) || spokenCounts.length !== scriptWords.length) return null;

  // زمانِ هر توکنِ خوانده‌شده
  const tokens = [];
  let prevEnd = 0;
  for (const c of chunks) {
    const toks = tokenize(c.text);
    if (toks.length === 0) continue;
    if (!Number.isFinite(c.startSec) || !Number.isFinite(c.endSec) || c.endSec < c.startSec) return null;
    if (c.startSec < prevEnd - 0.01) return null; // زمان‌ها باید یکنوا باشن
    const ws = toks.map(weight);
    const total = ws.reduce((a, b) => a + b, 0);
    let cursor = c.startSec;
    toks.forEach((_, i) => {
      const start = cursor;
      cursor += ((c.endSec - c.startSec) * ws[i]) / total;
      tokens.push({ start, end: i === toks.length - 1 ? c.endSec : cursor });
    });
    prevEnd = c.endSec;
  }

  const totalSpoken = spokenCounts.reduce((a, b) => a + b, 0);
  if (tokens.length !== totalSpoken) return null;

  const out = [];
  let t = 0;
  for (let k = 0; k < scriptWords.length; k++) {
    const n = spokenCounts[k];
    if (!(n >= 1)) return null;
    out.push({ start: tokens[t].start, end: tokens[t + n - 1].end });
    t += n;
  }
  return out;
}

/**
 * همون تقسیمِ distributeDurations (کلمه w -> بخشِ floor(w/n*imageCount))، ولی
 * مدتِ هر بخش از زمانِ واقعیِ کلمه‌هاش می‌آد، نه سهمِ کلمه.
 * @returns {{durations:number[],captions:string[],ranges:[number,number][]}|null}
 */
export function distributeDurationsFromWordTimes(scriptWords, wordTimes, imageCount, totalDuration) {
  const n = scriptWords.length;
  if (n === 0 || wordTimes.length !== n || !(imageCount >= 1) || !(totalDuration > 0)) return null;

  // مرزها: هم‌اندازه، ولی تا ±۳ کلمه به نقطه‌گذاری نزدیک و دور از کلمه‌ی معلق (segmentBoundaries.js)
  const starts = computeSegmentStarts(scriptWords, imageCount);
  if (starts.some((f) => f === -1)) return null; // بخشِ خالی (کلمه کمتر از بخش) — همون تخمینِ قبلی
  const segRanges = rangesFromStarts(starts, n);
  const first = segRanges.map((r) => r[0]);
  const last = segRanges.map((r) => r[1]);

  const durations = [];
  const captions = [];
  const ranges = [];
  let start = 0;
  for (let b = 0; b < imageCount; b++) {
    const lastWord = last[b];
    const end =
      b === imageCount - 1
        ? totalDuration
        : (Math.min(wordTimes[lastWord].end, totalDuration) + wordTimes[last[b] + 1].start) / 2;
    const d = end - start;
    if (!(d >= 0.25)) return null; // بخشِ خیلی کوتاه/منفی: داده مشکوکه
    durations.push(d);
    captions.push(scriptWords.slice(first[b], lastWord + 1).join(" "));
    ranges.push([first[b], lastWord]);
    start = end;
  }
  return { durations, captions, ranges };
}

/**
 * مدتِ هر جمله‌ی زیرنویسِ SRT از زمانِ واقعیِ کلمه‌ها.
 * @param {string[]} sentences  خروجیِ splitSentences(script)
 * @returns {number[]|null}
 */
export function sentenceDurationsFromWordTimes(sentences, wordTimes, totalDuration) {
  if (!sentences.length || !(totalDuration > 0)) return null;
  const counts = sentences.map((s) => tokenize(s).length);
  if (counts.some((c) => c === 0)) return null;
  if (counts.reduce((a, b) => a + b, 0) !== wordTimes.length) return null;

  const durations = [];
  let idx = 0;
  let start = 0;
  for (let i = 0; i < sentences.length; i++) {
    const lastWord = idx + counts[i] - 1;
    const end =
      i === sentences.length - 1
        ? totalDuration
        : (Math.min(wordTimes[lastWord].end, totalDuration) + wordTimes[lastWord + 1].start) / 2;
    const d = end - start;
    if (!(d > 0)) return null;
    durations.push(d);
    start = end;
    idx += counts[i];
  }
  return durations;
}

/**
 * کلِ زنجیره در یک تابع (همون چیزی که pipeline صدا می‌زنه — این‌جا هست تا
 * بدونِ اجرایِ pipeline قابلِ تست باشه):
 *   اسکریپت + جمله‌هایِ واقعاً خوانده‌شده → زمانِ هر کلمه → مدتِ بخش‌هایِ رسانه.
 * @param {string} script
 * @param {{text:string,startSec:number,endSec:number}[]} chunks  timingsِ Kokoro
 * @param {(word:string)=>string} spokenForm  تلفظِ یک کلمه (applyPronunciations)؛ پیش‌فرض: همون کلمه
 * @returns {{wordTimes:{start:number,end:number}[], durations:number[], ranges:[number,number][], scriptWords:string[]}|null}
 *   null = هر جایِ زنجیره نخوند → صدازننده به تخمینِ نسبی برمی‌گرده
 */
export function buildExactTimings({ script, chunks, imageCount, totalDuration, spokenForm = (w) => w }) {
  const scriptWords = tokenize(script);
  if (scriptWords.length === 0) return null;
  const spokenCounts = scriptWords.map((w) => Math.max(1, tokenize(spokenForm(w)).length));
  const wordTimes = alignWordTimes(scriptWords, chunks, spokenCounts);
  if (!wordTimes) return null;
  // زمانِ آخرین کلمه نباید از طولِ واقعیِ صدا بیشتر باشه (وگرنه داده مشکوکه)
  if (wordTimes[wordTimes.length - 1].end > totalDuration + 0.3) return null;
  const dist = distributeDurationsFromWordTimes(scriptWords, wordTimes, imageCount, totalDuration);
  if (!dist) return null;
  return { wordTimes, durations: dist.durations, ranges: dist.ranges, scriptWords };
}
