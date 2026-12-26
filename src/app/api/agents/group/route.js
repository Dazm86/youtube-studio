import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth/authOptions";
import { getAgent, listMessages, addMessage, clearMessages } from "@/lib/agents/db";
import { buildSystemPrompt, toolNamesFor, buildGroupTurn, GROUP_ID } from "@/lib/agents/catalog";
import { agentsConfig, runAgentLoop } from "@/lib/agents/llm";
import { ALL_TOOLS, ALL_EXECUTORS } from "@/lib/agents/tools";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// مسیرِ ثابتِ group از [id] اولویت داره، پس GET و DELETE هم اینجان.
// هر درخواست فقط نوبتِ یک ایجنته تا درخواست طولانی نشه.
async function guard(fn) {
  if (!(await getServerSession(authOptions))) {
    return NextResponse.json({ error: "وارد نشده‌اید" }, { status: 401 });
  }
  try {
    return NextResponse.json(await fn());
  } catch (err) {
    console.error("agents/group:", err.message);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function GET() {
  return guard(async () => ({ messages: await listMessages(GROUP_ID) }));
}

export async function DELETE() {
  return guard(async () => {
    await clearMessages(GROUP_ID);
    return { ok: true };
  });
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  return guard(async () => {
    const text = String(body.message || "").trim().slice(0, 4000);
    if (text) await addMessage(GROUP_ID, "user", text);
    const agent = await getAgent(String(body.speaker || ""));
    if (!agent) throw new Error("ایجنت پیدا نشد");
    const history = await listMessages(GROUP_ID, 16);
    if (!history.length) throw new Error("اول یک پیام بنویس");
    const names = toolNamesFor(agent);
    const result = await runAgentLoop({
      system: buildSystemPrompt(agent),
      history: [{ role: "user", content: buildGroupTurn(history, agent.name) }],
      tools: ALL_TOOLS.filter((t) => names.includes(t.function.name)),
      executors: ALL_EXECUTORS,
      config: agentsConfig(),
    });
    const content = `${agent.icon} ${agent.name}:\n${result.reply}`;
    await addMessage(GROUP_ID, "assistant", content);
    return { content, proposals: result.proposals };
  });
}
