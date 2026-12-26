// تستِ ایجنت‌ها با fetch ساختگی (بدونِ شبکه و node_modules)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

async function load(name) {
  const tmp = path.join(os.tmpdir(), `agents-${name}-${process.pid}.mjs`);
  fs.copyFileSync(new URL(`../src/lib/agents/${name}.js`, import.meta.url), tmp);
  const mod = await import(tmp);
  fs.unlinkSync(tmp);
  return mod;
}
const c = await load("catalog");
const l = await load("llm");

assert.equal(c.validateAgentInput({ name: "a", instructions: "x".repeat(20) }).ok, false);
assert.deepEqual(c.validateAgentInput({ name: "تست", instructions: "x".repeat(20), access: ["logs", "hack", "__proto__"] }).value.access, ["logs"]);
const h = c.trimHistory(Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: String(i) })).concat({ role: "user", content: "آخر" }));
assert.ok(h.length <= 12 && h[0].role === "user" && h.at(-1).content === "آخر");

// هوشِ ایجنت‌ها به کلیدِ ساختِ ویدیو برنمی‌گرده
assert.equal(l.agentsConfig({ GROQ_API_KEY: "g" }).apiKey, null);
await assert.rejects(l.runAgentLoop({ system: "s", history: [], tools: [], executors: {}, config: l.agentsConfig({}) }), /AGENTS_API_KEY/);

// ابزارِ غیرمجاز اجرا نمی‌شه و tool_calls عیناً برمی‌گرده
const bodies = [];
const call = (name) => ({ id: name, type: "function", function: { name, arguments: "{}" }, extra_content: { sig: 1 } });
const replies = [{ tool_calls: [call("ok"), call("secret")] }, { content: "تمام" }];
const fetchFn = async (_u, o) => {
  bodies.push(JSON.parse(o.body));
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: replies.shift() }] }) };
};
let secretRan = false;
const r = await l.runAgentLoop({
  system: "s", history: [{ role: "user", content: "q" }],
  tools: [{ type: "function", function: { name: "ok" } }],
  executors: { ok: async () => 1, secret: async () => (secretRan = true) },
  config: { apiKey: "k", baseUrl: "http://x", model: "m" }, fetchFn,
});
assert.equal(r.reply, "تمام");
assert.equal(secretRan, false);
assert.equal(bodies[1].messages[2].tool_calls[0].extra_content.sig, 1);

const limited = async () => ({ ok: false, status: 429, json: async () => ({}) });
await assert.rejects(l.runAgentLoop({ system: "s", history: [], tools: [], executors: {}, config: { apiKey: "k", baseUrl: "http://x", model: "m" }, fetchFn: limited }), /سهمیه/);

const turn = c.buildGroupTurn([{ role: "user", content: "موضوع؟" }, { role: "assistant", content: "💡 x: y" }], "فنی");
assert.ok(turn.includes("[صاحب کانال] موضوع؟") && turn.includes("💡 x: y") && turn.includes("فنی"));
for (const ok of ["src/lib/db/index.js", "package.json", ".github/workflows/render-worker.yml"]) assert.equal(c.isSafeRepoPath(ok), true, ok);
for (const no of [".env", "a/.env.local", "../x", "/etc/passwd", "k.pem", "client_secret_1.json", "service-account.json", ""]) assert.equal(c.isSafeRepoPath(no), false, no);
// هر ابزارِ تعریف‌شده در دسترسی‌ها باید تو کد وجود داشته باشه
const src = ["../src/lib/assistant/tools.js", "../src/lib/agents/tools.js", "../src/lib/agents/external.js"]
  .map((f) => fs.readFileSync(new URL(f, import.meta.url), "utf8")).join("\n");
for (const n of Object.values(c.ACCESS).flatMap((a) => a.tools)) assert.ok(src.includes(`name: "${n}"`) || src.includes(`"${n}",`), n);

console.log("agents: همه‌ی تست‌ها گذشت");
