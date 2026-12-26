import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth/authOptions";
import { listReviews } from "@/lib/review/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  if (!(await getServerSession(authOptions))) return NextResponse.json({ error: "وارد نشده‌اید" }, { status: 401 });
  try {
    return NextResponse.json({ reviews: await listReviews() });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
