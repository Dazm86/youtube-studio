import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth/authOptions";
import { getAgent, listMessages, addExchange, clearMessages, deleteAgent } from "@/lib/agents/db";
import { buildSystemPrompt, toolNamesFor, trimHistory, GROUP_ID } from "@/lib/agents/catalog";
import { agentsConfig, runAgentLoop } from "@/lib/agents/llm";
import { ALL_TOOLS, ALL_EXECUTORS } from "@/lib/agents/tools";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function handle(params, fn) {
  if (!(await getServerSession(authOptions))) {
    return NextResponse.json({ error: "وارد نشده‌اید" }, { status: 401 });
  }
  try {
    const { id } = await params;
    const agent = id === GROUP_ID ? null : await getAgent(id);
    if (!agent) return NextResponse.json({ error: "ایجنت پیدا نشد" }, { status: 404 });
    return NextResponse.json(await fn(agent));
  } catch (err) {
    console.error("agents:", err.message);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function GET(_req, { params }) {
  return handle(params, async (agent) => ({ messages: await listMessages(agent.id) }));
}

export async function POST(req, { params }) {
  const body = await req.json().catch(() => ({}));
  const text = String(body.message || "").trim().slice(0, 4000);
  if (!text) return NextResponse.json({ error: "پیام خالیه" }, { status: 400 });
  return handle(params, async (agent) => {
    const names = toolNamesFor(agent);
    const result = await runAgentLoop({
      system: buildSystemPrompt(agent),
      history: trimHistory([...(await listMessages(agent.id, 12)), { role: "user", content: text }]),
      tools: ALL_TOOLS.filter((t) => names.includes(t.function.name)),
      executors: ALL_EXECUTORS,
      config: agentsConfig(),
    });
    await addExchange(agent.id, text, result.reply);
    return result;
  });
}

// ?agent=1 → خودِ ایجنتِ دلخواه حذف می‌شه؛ بدونش فقط گفتگو پاک می‌شه
export async function DELETE(req, { params }) {
  const removeAgent = new URL(req.url).searchParams.get("agent") === "1";
  return handle(params, async (agent) => {
    if (removeAgent && agent.custom) await deleteAgent(agent.id);
    else await clearMessages(agent.id);
    return { ok: true };
  });
}
