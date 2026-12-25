import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth/authOptions";
import { listAgents, createAgent } from "@/lib/agents/db";
import { validateAgentInput } from "@/lib/agents/catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const unauthorized = () => NextResponse.json({ error: "وارد نشده‌اید" }, { status: 401 });

export async function GET() {
  if (!(await getServerSession(authOptions))) return unauthorized();
  try {
    return NextResponse.json({ agents: await listAgents() });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req) {
  if (!(await getServerSession(authOptions))) return unauthorized();
  const v = validateAgentInput(await req.json().catch(() => ({})));
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });
  try {
    return NextResponse.json({ agent: await createAgent(v.value) });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
