// ۲۰۲۶-۱۲-۲۰ — آخرین شبکه‌ی ایمنی: وقتی اسکن هیچ کاندیدِ قابلِ‌استفاده‌ای نداره
// (همه خالی یا همه تکراری)، به‌جایِ «۰ موضوع»، از seedهایی که کمتر پوشش داده
// شدن موضوعِ همیشه‌سبز (evergreen) ساخته می‌شه. بدونِ شبکه تو این فایل: تولیدِ متن
// با تابعِ تزریق‌شده‌ی `generate` انجام می‌شه (پیش‌فرض: همون generateText
// پروژه، با import تنبل تا ماژول بدونِ node_modules قابلِ تست بمونه).
import { contentTokens } from "../utils/topicSimilarity.js";
import { filterNewTopics } from "./dedupe.js";

/**
 * هر seed چند بار تو عنوان/موضوع‌هایِ موجود پوشش داده شده؟ (هم‌پوشانیِ ≥۵۰٪ کلماتِ seed)
 */
export function seedCoverage(seed, existingTexts) {
  const tokens = [...contentTokens(seed)];
  if (tokens.length === 0) return 0;
  let n = 0;
  for (const text of existingTexts || []) {
    const t = contentTokens(text);
    const hit = tokens.filter((w) => t.has(w)).length;
    if (hit / tokens.length >= 0.5) n++;
  }
  return n;
}

/**
 * کم‌پوشش‌ترین seedها. تساوی با چرخشِ روزانه شکسته می‌شه تا هر روز یک seedِ
 * متفاوت اول بیاد (و اسکن‌هایِ پشت‌سرهمِ یک روز تکرارِ هم نباشن).
 */
export function pickLeastCoveredSeeds(seeds, existingTexts, n = 3, rotation = Math.floor(Date.now() / 86400000)) {
  const list = [...new Set((seeds || []).filter(Boolean))];
  if (list.length === 0) return [];
  const rotated = list.map((s, i) => ({ s, i: (i + rotation) % list.length }));
  return rotated
    .map(({ s, i }) => ({ seed: s, cov: seedCoverage(s, existingTexts), order: i }))
    .sort((a, b) => a.cov - b.cov || a.order - b.order)
    .slice(0, n)
    .map((x) => x.seed);
}

const TEMPLATES = [
  (s) => `A simple beginner's guide to ${s}`,
  (s) => `Why ${s} is harder than it looks (and what actually helps)`,
  (s) => `5 small ${s} habits you can start tonight`,
];

export function heuristicEvergreenTopics(seeds, n = 3) {
  return (seeds || []).slice(0, n).map((seed, i) => ({
    topic: TEMPLATES[i % TEMPLATES.length](seed),
    angle: "",
    suggestedFormat: "both",
    seed,
  }));
}

function buildPrompt(seeds, recentTitles, n) {
  return `You plan videos for "The Mindful Path", a new mindfulness/personal-growth YouTube channel.
Trend data was unavailable this time, so propose ${n} EVERGREEN video topics (useful any week of the year), one per theme below, each a specific, searchable, non-generic idea.

Themes: ${seeds.map((s) => `"${s}"`).join(", ")}

Do NOT repeat or closely paraphrase these existing titles:
${(recentTitles || []).slice(0, 30).map((t) => `- ${t}`).join("\n") || "(none)"}

Reply with ONLY a JSON array of ${n} objects:
[{"topic":"specific topic","angle":"one-sentence take/hook","suggestedFormat":"short"|"long"|"both","theme":"the theme it came from"}]`;
}

export async function generateEvergreenTopics({
  seeds,
  existingTexts,
  n = 3,
  generate = null,
}) {
  const chosen = pickLeastCoveredSeeds(seeds, existingTexts, n);
  if (chosen.length === 0) return [];

  let items = [];
  try {
    const gen = generate || (await import("../providers/router.js")).generateText;
    const raw = await gen({ prompt: buildPrompt(chosen, existingTexts, n), maxTokens: 700, temperature: 0.7 });
    const m = String(raw).match(/\[[\s\S]*\]/);
    if (!m) throw new Error("no JSON array");
    items = JSON.parse(m[0])
      .filter((x) => x && typeof x.topic === "string" && x.topic.trim().length >= 8)
      .map((x) => ({
        topic: x.topic.trim().slice(0, 140),
        angle: String(x.angle || "").slice(0, 300),
        suggestedFormat: ["short", "long", "both"].includes(x.suggestedFormat) ? x.suggestedFormat : "both",
        seed: chosen.includes(x.theme) ? x.theme : chosen[0],
      }));
  } catch (err) {
    console.warn("[trends:evergreen] AI شکست خورد، قالبِ ساده استفاده می‌شه:", err.message);
  }
  if (items.length === 0) items = heuristicEvergreenTopics(chosen, n);

  // تکراری‌ها (نسبت به موجودها و بینِ خودشون) حذف
  const asCandidates = items.map((x) => ({ ...x, finalTopic: x.topic }));
  const { kept } = filterNewTopics(asCandidates, existingTexts);
  return kept.slice(0, n).map((x) => ({
    topic: x.topic,
    finalTopic: x.topic,
    angle: x.angle,
    suggestedFormat: x.suggestedFormat,
    seed: x.seed,
    reasoning:
      "موضوعِ همیشه‌سبز (evergreen): این اسکن کاندیدِ قابلِ‌استفاده‌ای نداشت، پس از seedهایی که کمتر پوشش داده شدن ساخته شد. امتیازِ ترند ندارد.",
    scoreSearchGrowth: null,
    scoreViewGrowth: null,
    scoreFreshness: null,
    scoreCompetition: null,
    scoreShortsFit: null,
    scoreLongFit: null,
    scoreTotal: 0,
    selectionTier: "evergreen",
    thresholdUsed: null,
    signals: {},
  }));
}
