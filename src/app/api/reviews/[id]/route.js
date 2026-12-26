import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions, refreshAccessToken } from "@/lib/auth/authOptions";
import { getRefreshToken } from "@/lib/db";
import { getReview, decideReview } from "@/lib/review/db";
import { approvedStatus } from "@/lib/review/videoReview";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// با توکنِ حسابِ اصلیِ کانال؛ فقط وضعیتِ انتشار عوض می‌شه
async function setVideoStatus(videoId, change) {
  const refreshToken = await getRefreshToken();
  if (!refreshToken) throw new Error("کانال وصل نیست؛ با حساب اصلی دوباره وارد شو");
  const token = await refreshAccessToken({ refreshToken });
  if (!token.accessToken) throw new Error("تمدیدِ توکنِ یوتیوب شکست خورد");
  const headers = { Authorization: `Bearer ${token.accessToken}`, "Content-Type": "application/json" };
  const base = "https://www.googleapis.com/youtube/v3/videos";
  const current = await fetch(`${base}?part=status&id=${encodeURIComponent(videoId)}`, { headers });
  const data = await current.json().catch(() => ({}));
  const status = data.items?.[0]?.status;
  if (!current.ok || !status) throw new Error("ویدیو روی یوتیوب پیدا نشد");
  // update کلِ status رو جایگزین می‌کنه، پس تنظیماتِ فعلی رو نگه می‌داریم
  const keep = {};
  for (const k of ["embeddable", "license", "publicStatsViewable", "selfDeclaredMadeForKids", "containsSyntheticMedia"]) {
    if (status[k] !== undefined) keep[k] = status[k];
  }
  const res = await fetch(`${base}?part=status`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ id: videoId, status: { ...keep, ...change } }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `YouTube خطای ${res.status} داد`);
  }
}

export async function POST(req, { params }) {
  if (!(await getServerSession(authOptions))) return NextResponse.json({ error: "وارد نشده‌اید" }, { status: 401 });
  const { action } = await req.json().catch(() => ({}));
  if (!["approve", "publish", "reject"].includes(action)) {
    return NextResponse.json({ error: "action نامعتبره" }, { status: 400 });
  }
  try {
    const { id } = await params;
    const review = await getReview(id);
    if (!review || review.status !== "pending") {
      return NextResponse.json({ error: "این ویدیو منتظرِ تأیید نیست" }, { status: 409 });
    }
    // رد کردن چیزی رو حذف نمی‌کنه؛ ویدیو خصوصی می‌مونه
    if (action !== "reject") {
      await setVideoStatus(
        id,
        approvedStatus({
          intendedPrivacy: review.intended_privacy,
          publishAt: review.publish_at,
          publishNow: action === "publish",
        })
      );
    }
    await decideReview(id, action === "reject" ? "rejected" : "approved");
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("reviews:", err.message);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
