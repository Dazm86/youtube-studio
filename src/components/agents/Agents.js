"use client";

import { useState, useEffect, useRef } from "react";
import { useSession, signIn } from "next-auth/react";
import { ACCESS } from "../../lib/agents/catalog";

async function api(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `خطا (${res.status})`);
  return data;
}
const post = (url, body) =>
  api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const EMPTY = { name: "", instructions: "", access: [] };

export default function Agents() {
  const { data: session } = useSession();
  const [agents, setAgents] = useState([]);
  const [activeId, setActiveId] = useState("ideas");
  const [messages, setMessages] = useState([]);
  const [proposals, setProposals] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState(null);
  const current = useRef(activeId);
  current.current = activeId;
  const bottom = useRef(null);
  const signedIn = !!session;

  useEffect(() => {
    if (signedIn) api("/api/agents").then((d) => setAgents(d.agents)).catch((e) => setError(e.message));
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn) return;
    setMessages([]);
    setProposals([]);
    setError("");
    api(`/api/agents/${activeId}`)
      .then((d) => current.current === activeId && setMessages(d.messages))
      .catch((e) => setError(e.message));
  }, [signedIn, activeId]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [messages, busy]);

  if (!session) {
    return (
      <main className="min-h-screen bg-bg text-text flex flex-col items-center justify-center px-6 gap-4 text-center">
        <p className="text-text-muted">برای گفتگو باید وارد بشی.</p>
        <button onClick={() => signIn("google")} className="btn-primary px-6">ورود با گوگل</button>
      </main>
    );
  }

  const agent = agents.find((a) => a.id === activeId);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    const id = activeId;
    setBusy(true);
    setError("");
    setInput("");
    setProposals([]);
    setMessages((m) => [...m, { role: "user", content: text }]);
    try {
      const data = await post(`/api/agents/${id}`, { message: text });
      if (current.current === id) {
        setMessages((m) => [...m, { role: "assistant", content: data.reply }]);
        setProposals(data.proposals || []);
      }
    } catch (e) {
      if (current.current === id) {
        setError(e.message);
        setMessages((m) => m.slice(0, -1));
        setInput(text);
      }
    }
    setBusy(false);
  }

  async function approve(index) {
    const p = proposals[index];
    if (p.saved || p.saving) return;
    const mark = (patch) => setProposals((list) => list.map((x, i) => (i === index ? { ...x, ...patch } : x)));
    mark({ saving: true });
    try {
      await post("/api/ideas", p);
      mark({ saving: false, saved: true });
    } catch (e) {
      mark({ saving: false });
      setError(e.message);
    }
  }

  // متنِ جواب رو تو کادرِ ایجنتِ دیگه می‌ذاره؛ خودکار فرستاده نمی‌شه
  function handOff(targetId, content) {
    if (!targetId) return;
    setActiveId(targetId);
    setInput(content.slice(0, 4000));
  }

  async function remove(wholeAgent) {
    if (!window.confirm(wholeAgent ? "این ایجنت حذف بشه؟" : "گفتگو پاک بشه؟")) return;
    try {
      await api(`/api/agents/${activeId}${wholeAgent ? "?agent=1" : ""}`, { method: "DELETE" });
      setMessages([]);
      setProposals([]);
      if (wholeAgent) {
        setAgents((list) => list.filter((a) => a.id !== activeId));
        setActiveId("ideas");
      }
    } catch (e) {
      setError(e.message);
    }
  }

  async function create() {
    try {
      const data = await post("/api/agents", form);
      setAgents((list) => [...list, data.agent]);
      setActiveId(data.agent.id);
      setForm(null);
    } catch (e) {
      setError(e.message);
    }
  }

  const toggleAccess = (key) =>
    setForm({ ...form, access: form.access.includes(key) ? form.access.filter((a) => a !== key) : [...form.access, key] });

  return (
    <main className="min-h-screen bg-bg text-text px-4 py-6 max-w-2xl mx-auto">
      <h1 className="text-xl font-bold mb-3">🧠 ایجنت‌ها</h1>

      <div className="flex flex-wrap gap-2 mb-3">
        {agents.map((a) => (
          <button key={a.id} onClick={() => setActiveId(a.id)} disabled={busy} className={a.id === activeId ? "btn-secondary" : "btn-ghost"}>
            {a.icon} {a.name}
          </button>
        ))}
        <button className="btn-ghost" onClick={() => setForm(form ? null : EMPTY)}>＋ ایجنت جدید</button>
      </div>

      {form && (
        <div className="card mb-3">
          <label className="field-label">اسم</label>
          <input className="field-input mb-3" value={form.name} maxLength={40} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <label className="field-label">دستورالعمل</label>
          <textarea className="field-textarea mb-3" rows={3} maxLength={2000} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
          <div className="flex flex-wrap gap-3 mb-3 text-xs">
            {Object.entries(ACCESS).map(([key, { label }]) => (
              <label key={key} className="flex items-center gap-1">
                <input type="checkbox" checked={form.access.includes(key)} onChange={() => toggleAccess(key)} />
                {label}
              </label>
            ))}
          </div>
          <button className="btn-primary w-full" onClick={create}>ساخت</button>
        </div>
      )}

      <div className="card">
        <div className="space-y-2 mb-3 overflow-y-auto" style={{ maxHeight: "55vh" }}>
          {messages.length === 0 && !busy && <p className="text-xs text-text-muted">سوالت رو بنویس.</p>}
          {messages.map((m, i) => (
            <div key={i} className={`text-sm rounded-md p-2 whitespace-pre-wrap break-words ${m.role === "user" ? "bg-surface-raised" : "bg-teal/10 border border-teal/20"}`} dir="auto">
              {m.content}
              {m.role === "assistant" && (
                <select className="field-select mt-2 text-xs" value="" disabled={busy} onChange={(e) => handOff(e.target.value, m.content)}>
                  <option value="">↪ بفرست به ایجنت دیگر…</option>
                  {agents.filter((a) => a.id !== activeId).map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              )}
            </div>
          ))}
          {busy && <p className="text-xs text-text-muted">در حال فکر کردن...</p>}
          <div ref={bottom} />
        </div>

        {proposals.map((p, i) => (
          <div key={i} className="flex items-center gap-2 mb-2">
            <span className="text-sm flex-1 break-words" dir="auto">💡 {p.idea}</span>
            <button className="btn-secondary shrink-0" disabled={p.saved || p.saving} onClick={() => approve(i)}>
              {p.saved ? "✓ تو صف" : "افزودن به صف"}
            </button>
          </div>
        ))}

        {error && <div className="text-xs text-danger mb-2">{error}</div>}

        <div className="flex gap-2">
          <textarea className="field-textarea flex-1" rows={2} dir="auto" value={input} maxLength={4000} onChange={(e) => setInput(e.target.value)} placeholder="پیام..." />
          <button className="btn-primary shrink-0" onClick={send} disabled={busy || !input.trim() || !agent}>بفرست</button>
        </div>
        <div className="flex gap-2 mt-2">
          <button className="btn-ghost" onClick={() => remove(false)} disabled={busy}>پاک کردن گفتگو</button>
          {agent?.custom && (
            <button className="btn-danger-ghost" onClick={() => remove(true)} disabled={busy}>حذف ایجنت</button>
          )}
        </div>
      </div>
    </main>
  );
}
