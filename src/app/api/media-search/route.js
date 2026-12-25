import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth/authOptions";
import { searchMedia, needsTranslation, SOURCES } from "@/lib/media/search";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// کلید از همون صفحه‌ی «ارائه‌دهنده‌ها» میاد؛ اگه دیتابیس در دسترس نبود، از env
async function findKey(service, envName) {
  try {
    const { getProvidersForCapability } = await import("@/lib/db/index");
    const { resolveApiKey } = await import("@/lib/providers/router");
    const rows = await getProvidersForCapability("image");
    const row = rows.find((r) => r.service === service);
    const key = row && resolveApiKey(row);
    if (key) return key;
  } catch (err) {
    console.warn(`media-search: خوندنِ کلیدِ ${service} از دیتابیس شکست خورد:`, err.message);
  }
  return process.env[envName] || null;
}

// عبارتِ فارسی با همون مدلِ متنیِ پروژه به چند عبارتِ کوتاهِ انگلیسی تبدیل می‌شه
async function toEnglishQueries(q) {
  const { generateText } = await import("@/lib/providers/router");
  const raw = await generateText({
    prompt: `Turn this stock photo/video search request into up to 3 short English search queries (2-4 words each), most literal first. The channel is about mindfulness and calm living. Return ONLY JSON: {"queries":["..."]}\nRequest: ${JSON.stringify(q)}`,
    jsonMode: true,
    temperature: 0.2,
    maxTokens: 800,
  });
  const queries = JSON.parse(raw).queries;
  if (!Array.isArray(queries) || queries.length === 0) throw new Error("پاسخِ ترجمه نامعتبر بود");
  return queries.map(String);
}

export async function POST(req) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "وارد نشده‌اید" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const q = String(body.query || "").trim().slice(0, 200);
  if (!q) return NextResponse.json({ error: "عبارتِ جستجو خالیه" }, { status: 400 });

  let queries = [q];
  if (needsTranslation(q)) {
    try {
      queries = await toEnglishQueries(q);
    } catch (err) {
      console.error("media-search: ترجمه شکست خورد:", err.message);
      return NextResponse.json(
        { error: "ترجمه‌ی عبارت ممکن نشد — دوباره امتحان کن یا انگلیسی بنویس." },
        { status: 502 }
      );
    }
  }

  try {
    const [pexels, pixabay] = await Promise.all([
      findKey("pexels", "PEXELS_API_KEY"),
      findKey("pixabay", "PIXABAY_API_KEY"),
    ]);
    const sources = Array.isArray(body.sources) ? body.sources.filter((s) => SOURCES.includes(s)) : SOURCES;
    const result = await searchMedia(
      {
        queries,
        kind: body.kind === "video" ? "video" : "image",
        orientation: ["portrait", "landscape"].includes(body.orientation) ? body.orientation : "",
        duration: ["short", "long"].includes(body.duration) ? body.duration : "",
        sources,
      },
      { pexels, pixabay }
    );
    return NextResponse.json(result);
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
