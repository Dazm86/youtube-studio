"use client";

import { useState } from "react";
import { useSession, signIn } from "next-auth/react";
import { buildCredit } from "../../lib/media/search";

const SOURCE_LABELS = { pexels: "Pexels", pixabay: "Pixabay", commons: "Wikimedia Commons" };

export default function MediaSearch() {
  const { data: session, status } = useSession();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("video");
  const [orientation, setOrientation] = useState("portrait");
  const [duration, setDuration] = useState("");
  const [sources, setSources] = useState(Object.keys(SOURCE_LABELS));
  const [result, setResult] = useState(null);
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");

  if (status === "loading") return null;
  if (!session) {
    return (
      <main className="min-h-screen bg-bg text-text flex flex-col items-center justify-center px-6 gap-4 text-center">
        <p className="text-text-muted">برای جستجو باید وارد بشی.</p>
        <button onClick={() => signIn("google")} className="btn-primary px-6">
          ورود با گوگل
        </button>
      </main>
    );
  }

  async function search(e) {
    e.preventDefault();
    if (busy || !query.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/media-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, kind, orientation, duration: kind === "video" ? duration : "", sources }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "خطا در جستجو");
      setResult(data);
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  }

  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
    } catch {
      setError("کپی ممکن نشد");
    }
  }

  const isPicked = (it) => picked.some((p) => p.id === it.id);
  const togglePick = (it) => {
    setCopied("");
    setPicked(isPicked(it) ? picked.filter((p) => p.id !== it.id) : [...picked, it]);
  };
  const toggleSource = (s) =>
    setSources(sources.includes(s) ? sources.filter((x) => x !== s) : [...sources, s]);

  return (
    <main className="min-h-screen bg-bg text-text px-4 py-6 max-w-3xl mx-auto">
      <h1 className="text-xl font-bold mb-1">🔎 جستجوی رسانه</h1>
      <p className="text-sm text-text-muted mb-5">
        عکس و ویدیو از منابعی با مجوزِ مناسبِ یوتیوب. می‌تونی فارسی بنویسی.
      </p>

      <form onSubmit={search} className="card mb-4">
        <input
          className="field-input w-full mb-3"
          value={query}
          maxLength={200}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="مثلاً: مه صبحگاهی در جنگل"
        />
        <div className="flex gap-2 mb-3">
          <select className="field-select" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="video">ویدیو</option>
            <option value="image">عکس</option>
          </select>
          <select className="field-select" value={orientation} onChange={(e) => setOrientation(e.target.value)}>
            <option value="portrait">عمودی (شورت)</option>
            <option value="landscape">افقی (لانگ)</option>
            <option value="">هر دو</option>
          </select>
          {kind === "video" && (
            <select className="field-select" value={duration} onChange={(e) => setDuration(e.target.value)}>
              <option value="">هر مدت</option>
              <option value="short">تا ۲۰ ثانیه</option>
              <option value="long">بیشتر از ۲۰</option>
            </select>
          )}
        </div>
        <div className="flex flex-wrap gap-3 mb-3 text-xs">
          {Object.entries(SOURCE_LABELS).map(([id, label]) => (
            <label key={id} className="flex items-center gap-1">
              <input type="checkbox" checked={sources.includes(id)} onChange={() => toggleSource(id)} />
              {label}
            </label>
          ))}
        </div>
        <button type="submit" disabled={busy || !query.trim() || sources.length === 0} className="btn-primary w-full">
          {busy ? "در حال جستجو..." : "جستجو"}
        </button>
      </form>

      {error && <div className="text-sm text-danger mb-3">{error}</div>}

      {result && (
        <>
          <div className="flex flex-wrap gap-2 mb-2">
            {result.states.map((s) => (
              <span key={s.source} className="badge-neutral">
                {SOURCE_LABELS[s.source]}: {s.message}
              </span>
            ))}
          </div>
          <p className="text-xs text-text-muted mb-3" dir="ltr">{result.queries.join(" · ")}</p>
        </>
      )}

      {picked.length > 0 && (
        <div className="card mb-4 flex flex-wrap items-center gap-2">
          <span className="text-sm flex-1">{picked.length} مورد انتخاب شده</span>
          <button className="btn-secondary" onClick={() => copy(picked.map(buildCredit).join("\n"), "credits")}>
            {copied === "credits" ? "کپی شد ✓" : "کپیِ منابع برای توضیحات"}
          </button>
          <button className="btn-ghost" onClick={() => setPicked([])}>پاک کن</button>
        </div>
      )}

      {result && result.items.length === 0 && <p className="text-sm text-text-muted">نتیجه‌ای پیدا نشد.</p>}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {result?.items.map((it) => (
          <div key={it.id} className="card" style={{ padding: "0.5rem" }}>
            {it.kind === "video" ? (
              <video src={it.url} poster={it.thumb || undefined} controls preload="none" playsInline className="w-full h-48 object-contain rounded-md" />
            ) : (
              <img src={it.thumb || it.url} alt={it.title} loading="lazy" className="w-full h-48 object-cover rounded-md" />
            )}
            <p className="text-xs text-text-muted mt-2 truncate" dir="ltr">
              {it.source} · {it.license}
              {it.durationSec ? ` · ${Math.round(it.durationSec)}s` : ""}
            </p>
            <p className="text-xs truncate" dir="ltr">{it.author || it.title}</p>
            <div className="flex flex-wrap gap-1 mt-2">
              <button className={isPicked(it) ? "btn-secondary" : "btn-ghost"} onClick={() => togglePick(it)}>
                {isPicked(it) ? "✓ انتخاب" : "انتخاب"}
              </button>
              <a href={it.url} target="_blank" rel="noreferrer" className="btn-ghost">فایل</a>
              <a href={it.pageUrl} target="_blank" rel="noreferrer" className="btn-ghost">صفحه</a>
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}
