import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth/authOptions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function getSynthesizeSpeech() {
  const { synthesizeSpeech } = await import("@/lib/providers/router");
  return synthesizeSpeech;
}

export async function POST(req) {
  const session = await getServerSession(authOptions);

  if (!session) {
    return NextResponse.json({ error: "وارد نشده‌اید" }, { status: 401 });
  }

  const { text, voice } = await req.json();

  if (!text) {
    return NextResponse.json({ error: "متنی ارسال نشده" }, { status: 400 });
  }

  try {
    // voice اختیاریه — هر ارائه‌دهنده‌ی صدا (msedge-tts، OpenAI،
    // ElevenLabs...) فضای اسم صدای خودش رو داره، پس اگه فرستاده نشه
    // همون پیش‌فرض provider انتخاب‌شده استفاده می‌شه.
    const synthesizeSpeech = await getSynthesizeSpeech();
    const { buffer, mimeType } = await synthesizeSpeech({ text, voice });

    // Kokoro معمولاً mp3 برمی‌گردونه ولی اگه انکودِ mp3 شکست بخوره wav؛
    // پسوندِ فایل باید با محتوا بخونه.
    const ext = (mimeType || "").includes("wav") ? "wav" : "mp3";
    return new NextResponse(buffer, {
      headers: {
        "Content-Type": mimeType || "audio/mpeg",
        "Content-Disposition": `attachment; filename=narration.${ext}`,
      },
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
