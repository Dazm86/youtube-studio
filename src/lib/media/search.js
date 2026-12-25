// جستجویِ چندمنبعیِ رسانه برایِ صفحه‌ی «/media».
// عمداً هیچ import ای نداره (تست‌ها با node خالی و بدونِ node_modules اجرا می‌شن).
// فقط منابعی که برایِ استفاده در یوتیوب مناسب‌اند: Pexels، Pixabay و
// Wikimedia Commons (فقط مالکیتِ عمومی / CC0 / CC BY).

export const SOURCES = ["pexels", "pixabay", "commons"];
const TIMEOUT_MS = 20000;
const UA = "MindfulPathStudio/1.0 (media search)";

export function needsTranslation(q) {
  // هر حرفِ غیرلاتین (فارسی، عربی، ...)
  return /(?=\p{L})(?!\p{Script=Latin})./u.test(String(q || ""));
}

export function isAllowedLicense(name) {
  const s = String(name || "").trim();
  if (/\b(nc|nd|sa)\b/i.test(s)) return false;
  return /^(cc0|public domain|pd\b|cc[ -]by[ -]?\d)/i.test(s);
}

const strip = (s) => String(s || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

async function getJSON(fetchFn, url, headers = {}) {
  const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // آدرس رو تو پیامِ خطا نمی‌ذاریم چون کلیدِ Pixabay داخلشه
    throw new Error(`HTTP ${res.status}: ${strip(text).slice(0, 120) || "پاسخ نامعتبر"}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${data.error || data.message || ""}`.trim());
  return data;
}

// Pixabay طبقِ قوانینش باید پاسخ‌ها رو ۲۴ ساعت کش کرد
const pixabayCache = new Map();
async function pixabayJSON(fetchFn, url) {
  const hit = pixabayCache.get(url);
  if (hit && Date.now() - hit.at < 24 * 3600 * 1000) return hit.data;
  const data = await getJSON(fetchFn, url);
  if (pixabayCache.size >= 100) pixabayCache.delete(pixabayCache.keys().next().value);
  pixabayCache.set(url, { at: Date.now(), data });
  return data;
}

async function pexels({ fetchFn, key, query, kind, orientation, count }) {
  const base = kind === "video" ? "https://api.pexels.com/videos/search" : "https://api.pexels.com/v1/search";
  const params = new URLSearchParams({ query, per_page: String(count) });
  if (orientation) params.set("orientation", orientation);
  const data = await getJSON(fetchFn, `${base}?${params}`, { Authorization: key });
  if (kind === "video") {
    return (data.videos || []).map((v) => {
      const files = (v.video_files || []).filter((f) => f.file_type === "video/mp4");
      const long = (f) => Math.max(f.width || 0, f.height || 0);
      const sorted = files.sort((a, b) => long(a) - long(b));
      const best = sorted.find((f) => long(f) >= 1280) || sorted[sorted.length - 1];
      return best && {
        id: `pexels-v${v.id}`, kind, source: "Pexels", title: "", thumb: v.image,
        url: best.link, pageUrl: v.url, author: v.user?.name || "", license: "Pexels License",
        width: best.width, height: best.height, durationSec: v.duration,
      };
    }).filter(Boolean);
  }
  return (data.photos || []).map((p) => ({
    id: `pexels-i${p.id}`, kind, source: "Pexels", title: p.alt || "", thumb: p.src.medium,
    url: p.src.large2x, pageUrl: p.url, author: p.photographer || "", license: "Pexels License",
    width: p.width, height: p.height,
  }));
}

async function pixabay({ fetchFn, key, query, kind, orientation, count }) {
  const params = new URLSearchParams({
    key, q: query.slice(0, 100), safesearch: "true", per_page: String(Math.max(3, count)),
  });
  if (kind === "video") {
    const data = await pixabayJSON(fetchFn, `https://pixabay.com/api/videos/?${params}`);
    return (data.hits || []).map((h) => {
      const v = h.videos?.large?.url ? h.videos.large : h.videos?.medium;
      return v?.url && {
        id: `pixabay-v${h.id}`, kind, source: "Pixabay", title: h.tags || "",
        thumb: v.thumbnail || h.videos?.tiny?.thumbnail || "",
        url: v.url, pageUrl: h.pageURL, author: h.user || "", license: "Pixabay Content License",
        width: v.width, height: v.height, durationSec: h.duration,
      };
    }).filter(Boolean);
  }
  params.set("image_type", "photo");
  if (orientation) params.set("orientation", orientation === "portrait" ? "vertical" : "horizontal");
  const data = await pixabayJSON(fetchFn, `https://pixabay.com/api/?${params}`);
  return (data.hits || []).map((h) => ({
    id: `pixabay-i${h.id}`, kind, source: "Pixabay", title: h.tags || "", thumb: h.webformatURL,
    url: h.largeImageURL, pageUrl: h.pageURL, author: h.user || "", license: "Pixabay Content License",
    width: h.imageWidth, height: h.imageHeight,
  }));
}

async function commons({ fetchFn, query, kind, count }) {
  const params = new URLSearchParams({
    action: "query", format: "json", generator: "search",
    gsrsearch: `filetype:${kind === "video" ? "video" : "bitmap"} ${query}`,
    gsrnamespace: "6", gsrlimit: String(Math.min(count * 2, 50)), // بخشی با فیلترِ مجوز حذف می‌شه
    prop: "imageinfo", iiprop: "url|size|extmetadata", iiurlwidth: "640",
  });
  const data = await getJSON(fetchFn, `https://commons.wikimedia.org/w/api.php?${params}`, { "User-Agent": UA });
  if (data.error) throw new Error(data.error.info || "خطای Commons");
  return Object.values(data.query?.pages || {})
    .sort((a, b) => a.index - b.index)
    .map((p) => {
      const info = p.imageinfo?.[0];
      const meta = info?.extmetadata || {};
      const license = strip(meta.LicenseShortName?.value);
      if (!info?.url || !isAllowedLicense(license)) return null;
      return {
        id: `commons-${p.pageid}`, kind, source: "Wikimedia Commons",
        title: String(p.title || "").replace(/^File:/, ""), thumb: info.thumburl || "",
        url: info.url, pageUrl: info.descriptionurl, author: strip(meta.Artist?.value), license,
        width: info.width, height: info.height, durationSec: info.duration || undefined,
      };
    })
    .filter(Boolean)
    .slice(0, count);
}

const ADAPTERS = { pexels, pixabay, commons };

export function filterItems(items, { orientation, duration } = {}) {
  return items.filter((it) => {
    // موردی که ابعاد/مدت نداره حذف نمی‌شه (نمی‌دونیم، پس نگهش می‌داریم)
    if (orientation && it.width && it.height) {
      if (orientation === "portrait" ? it.height <= it.width : it.width < it.height) return false;
    }
    if (it.kind === "video" && it.durationSec) {
      if (duration === "short" && it.durationSec > 20) return false;
      if (duration === "long" && it.durationSec <= 20) return false;
    }
    return true;
  });
}

// نتیجه‌ها یکی‌درمیان از منابع چیده می‌شن تا یک منبع کلِ صفحه رو نگیره
export function interleave(lists) {
  const out = [];
  const seen = new Set();
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const it = l[i];
      if (it && !seen.has(it.id)) {
        seen.add(it.id);
        out.push(it);
      }
    }
  }
  return out;
}

export async function searchMedia(
  { queries, kind = "image", orientation = "", duration = "", sources = SOURCES, count = 15 },
  keys = {},
  fetchFn = fetch
) {
  const list = [...new Set((queries || []).map((q) => String(q || "").trim().slice(0, 100)).filter(Boolean))].slice(0, 3);
  if (list.length === 0) throw new Error("عبارتِ جستجو خالیه");

  const states = [];
  const perSource = await Promise.all(
    sources.filter((s) => ADAPTERS[s]).map(async (name) => {
      if (name !== "commons" && !keys[name]) {
        states.push({ source: name, ok: false, message: "کلید تنظیم نشده" });
        return [];
      }
      // خطایِ یک عبارت جلویِ عبارت‌هایِ بعدی رو نمی‌گیره
      let found = [];
      let error = "";
      for (const query of list) {
        try {
          const items = await ADAPTERS[name]({ fetchFn, key: keys[name], query, kind, orientation, count });
          found = interleave([found, filterItems(items, { orientation, duration })]);
        } catch (err) {
          error = err.message;
        }
        if (found.length >= count) break;
      }
      states.push({ source: name, ok: found.length > 0 || !error, message: found.length ? `${Math.min(found.length, count)} نتیجه` : error || "نتیجه‌ای نبود" });
      return found.slice(0, count);
    })
  );
  return { items: interleave(perSource), states, queries: list };
}

export function buildCredit(item) {
  const who = item.author ? ` by ${item.author}` : "";
  return `${item.kind === "video" ? "Video" : "Photo"}${who} (${item.source}, ${item.license}) ${item.pageUrl}`;
}
