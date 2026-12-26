"use client";

import { useState, useEffect, useCallback } from "react";
import { useSession, signIn } from "next-auth/react";

const STATUS = { pending: "منتظر تأیید", passed: "بدون مشکل", approved: "تأیید شد", rejected: "رد شد" };
const SEVERITY = { high: "🔴", medium: "🟡", low: "⚪" };
const PRIVACY = { public: "عمومی", unlisted: "فهرست‌نشده", private: "خصوصی" };

export default function Reviews() {
  const { data: session } = useSession();
  const [reviews, setReviews] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const signedIn = !!session;

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/reviews");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setReviews(data.reviews);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    if (signedIn) load();
  }, [signedIn, load]);

  if (!session) {
    return (
      <main className="min-h-screen bg-bg text-text flex flex-col items-center justify-center px-6 gap-4 text-center">
        <p className="text-text-muted">برای دیدنِ بررسی‌ها باید وارد بشی.</p>
        <button onClick={() => signIn("google")} className="btn-primary px-6">ورود با گوگل</button>
      </main>
    );
  }

  async function decide(videoId, action) {
    if (busy) return;
    if (action === "publish" && !window.confirm("همین الان عمومی بشه؟")) return;
    setBusy(videoId);
    setError("");
    try {
      const res = await fetch(`/api/reviews/${videoId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "خطا");
      await load();
    } catch (err) {
      setError(err.message);
    }
    setBusy("");
  }

  return (
    <main className="min-h-screen bg-bg text-text px-4 py-6 max-w-2xl mx-auto">
      <h1 className="text-xl font-bold mb-4">🎬 بررسی ویدیوها</h1>
      {error && <div className="text-sm text-danger mb-3">{error}</div>}
      {reviews?.length === 0 && <p className="text-sm text-text-muted">هنوز ویدیویی بررسی نشده.</p>}
      <ul className="space-y-3">
        {reviews?.map((r) => (
          <li key={r.video_id} className="card">
            <div className="flex items-start justify-between gap-2">
              <p className="font-medium break-words" dir="auto">{r.title || r.video_id}</p>
              <span className="badge-neutral shrink-0">{STATUS[r.status] || r.status}</span>
            </div>
            {r.report?.error && <p className="text-xs text-danger mt-2">بررسی اجرا نشد: {r.report.error}</p>}
            {r.report?.summary && <p className="text-sm mt-2">{r.report.summary}</p>}
            {r.report?.issues?.map((i, n) => (
              <p key={n} className="text-xs text-text-muted mt-1">
                {SEVERITY[i.severity]} <span dir="ltr">{i.time}</span> {i.detail}
              </p>
            ))}
            <p className="text-xs text-text-muted mt-2">
              تنظیمِ درخواستی: {PRIVACY[r.intended_privacy] || "خصوصی"}
              {r.publish_at ? ` · زمان‌بندی: ${new Date(r.publish_at).toLocaleString("fa-IR")}` : ""}
            </p>
            <div className="flex flex-wrap gap-2 mt-3">
              <a className="btn-ghost" href={`https://studio.youtube.com/video/${r.video_id}/edit`} target="_blank" rel="noreferrer">
                دیدن در استودیو
              </a>
              {r.status === "pending" && (
                <>
                  <button className="btn-secondary" disabled={!!busy} onClick={() => decide(r.video_id, "approve")}>✓ تأیید طبق تنظیم</button>
                  <button className="btn-ghost" disabled={!!busy} onClick={() => decide(r.video_id, "publish")}>انتشارِ عمومی</button>
                  <button className="btn-danger-ghost" disabled={!!busy} onClick={() => decide(r.video_id, "reject")}>رد (خصوصی بماند)</button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </main>
  );
}
