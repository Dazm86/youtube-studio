// هوشِ مخصوصِ صفحه‌ی ایجنت‌ها — عمداً از providers/router.js و کلیدِ Groq
// جداست تا گفتگو سهمیه‌ی ساختِ ویدیو رو مصرف نکنه. هیچ fallback ای به کلیدِ
// ساختِ ویدیو نداره. بدونِ import (تست با node خالی).
// پیش‌فرض: Gemini از طریقِ endpoint سازگار با OpenAI.

const DEFAULT_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const MAX_ROUNDS = 6;

export function agentsConfig(env = process.env) {
  return {
    apiKey: env.AGENTS_API_KEY || null,
    baseUrl: (env.AGENTS_BASE_URL || DEFAULT_BASE).replace(/\/+$/, ""),
    model: env.AGENTS_MODEL || DEFAULT_MODEL,
  };
}

export async function runAgentLoop({ system, history, tools, executors, config, fetchFn = fetch }) {
  if (!config.apiKey) throw new Error("AGENTS_API_KEY تنظیم نشده — کلیدِ Gemini رو تو env سرور بذار.");
  const messages = [{ role: "system", content: system }, ...history];
  const used = [];
  const proposals = [];

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await fetchFn(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model: config.model, messages, ...(tools.length ? { tools } : {}) }),
      signal: AbortSignal.timeout(60000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 429) throw new Error("سهمیه‌ی هوشِ ایجنت‌ها فعلاً تموم شده؛ کمی بعد دوباره امتحان کن.");
      const detail = (Array.isArray(data) ? data[0] : data)?.error?.message || "";
      throw new Error(`خطای مدل (HTTP ${res.status}) ${detail}`.trim());
    }
    const message = data?.choices?.[0]?.message;
    if (!message) throw new Error("پاسخِ نامعتبر از مدل");
    if (!message.tool_calls?.length) {
      const reply = String(message.content || "").trim();
      if (!reply) throw new Error("مدل جوابِ خالی داد");
      return { reply, used, proposals };
    }
    // پیام عیناً برمی‌گرده (Gemini امضایِ فکر رو داخلِ tool_calls می‌خواد)
    messages.push(message);
    for (const call of message.tool_calls) {
      const name = call.function?.name;
      let result;
      try {
        const args = JSON.parse(call.function?.arguments || "{}");
        // فقط ابزارهایی که همین ایجنت اجازه داره
        if (!tools.some((t) => t.function.name === name)) result = { error: "این ابزار مجاز نیست" };
        else result = await executors[name](args, { proposals });
      } catch (err) {
        result = { error: err.message };
      }
      used.push(name);
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result ?? null).slice(0, 6000) });
    }
  }
  return { reply: "به جوابِ نهایی نرسیدم؛ سوال رو ساده‌تر بپرس.", used, proposals };
}
