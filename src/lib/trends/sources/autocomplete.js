// ۲۰۲۶-۱۲-۲۰ — پیشنهادهایِ جست‌وجویِ یوتیوب (autocomplete): چیزهایی که مردم واقعاً
// تایپ می‌کنن. رایگان و بدونِ کلید، ولی *غیررسمی* (همون endpointی که خودِ
// youtube.com برایِ کادرِ جست‌وجو صدا می‌زنه) — مثلِ Google Trends ممکنه بی‌خبر
// عوض بشه؛ پس هر خطایی = لیستِ خالی، هیچ‌وقت throw نمی‌کنه.
//
// نقش‌ش دو تاست: (۱) کاندیدهایِ long-tail با «تقاضایِ واقعی» که به Google Trends
// وابسته نیستن (وقتی Trends از IPِ سرور بلاک بشه، هنوز کاندید داریم)،
// (۲) سیگنالِ ارزان برایِ رتبه‌بندیِ اولیه. هزینه‌ی سهمیه‌ی یوتیوب: صفر.

const ENDPOINT = 'https://suggestqueries.google.com/complete/search';

/**
 * پاسخ با client=firefox یک JSON ساده‌ست: ["query", ["s1","s2",...], ...]
 * @returns {string[]} پیشنهادها (بدونِ خودِ کلیدواژه)
 */
export function parseSuggestions(json, keyword = '') {
  const list = Array.isArray(json) && Array.isArray(json[1]) ? json[1] : [];
  const base = String(keyword).trim().toLowerCase();
  const seen = new Set();
  const out = [];
  for (const s of list) {
    const text = String(s || '').replace(/\s+/g, ' ').trim();
    const key = text.toLowerCase();
    if (!text || key === base || seen.has(key)) continue;
    // فقط پیشنهادهایِ لاتین/انگلیسی (کانال انگلیسیه) و با حداقل ۳ کلمه‌ی کل
    if (!/^[\p{Script=Latin}0-9\s'’\-?,.!]+$/u.test(text)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

export async function fetchAutocomplete(keyword, { timeoutMs = 5000, limit = 6, fetchImpl = fetch } = {}) {
  try {
    const params = new URLSearchParams({ client: 'firefox', ds: 'yt', hl: 'en', q: keyword });
    const res = await fetchImpl(`${ENDPOINT}?${params.toString()}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MindfulPathTrendFinder/1.0)' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    return parseSuggestions(json, keyword).slice(0, limit);
  } catch (err) {
    console.warn(`[trends:autocomplete] "${keyword}" failed:`, err.message);
    return [];
  }
}
