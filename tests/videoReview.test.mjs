// تستِ بررسیِ ویدیو (مدل ساختگی؛ ffmpeg واقعی اگه نصب باشه)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-"));
const mod = path.join(dir, "videoReview.mjs");
fs.copyFileSync(new URL("../src/lib/review/videoReview.js", import.meta.url), mod);
const m = await import(mod);

assert.equal(m.reviewConfig({}).mode, "flagged");
assert.equal(m.reviewConfig({ GROQ_API_KEY: "g" }).apiKey, null);
const clean = m.parseReport('```json\n{"verdict":"pass","issues":[]}\n```');
assert.equal(m.shouldHold("flagged", clean), false);
assert.equal(m.shouldHold("all", clean), true);
assert.equal(m.shouldHold("flagged", { error: "x" }), true);
assert.equal(m.shouldHold("flagged", m.parseReport('{"verdict":"pass","issues":[{"severity":"high"}]}')), true);
assert.throws(() => m.parseReport('{"summary":"?"}'));
// حجمِ ویدیویِ ۱۵ دقیقه‌ای هم زیرِ سقف می‌مونه
assert.ok((m.videoBitrate(900) + 32000) * 900 / 8 < 14 * 1024 * 1024);

const future = "2099-01-01T00:00:00.000Z";
assert.deepEqual(m.approvedStatus({ publishAt: future }), { privacyStatus: "private", publishAt: future });
assert.deepEqual(m.approvedStatus({ publishAt: "2000-01-01" }), { privacyStatus: "public" });
assert.deepEqual(m.approvedStatus({ intendedPrivacy: "unlisted" }), { privacyStatus: "unlisted" });

assert.equal(await m.reviewVideo({ env: {} }), null);
assert.equal(await m.reviewVideo({ env: { REVIEW_MODE: "off", AGENTS_API_KEY: "k" } }), null);

if (spawnSync("ffmpeg", ["-version"]).status === 0) {
  const src = path.join(dir, "in.mp4");
  spawnSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=s=1080x1920:d=2", "-f", "lavfi", "-i", "sine=d=2", "-shortest", "-pix_fmt", "yuv420p", src]);
  let sent;
  globalThis.fetch = async (_u, o) => {
    sent = JSON.parse(o.body);
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"verdict":"pass","issues":[]}' }] } }] }) };
  };
  const r = await m.reviewVideo({ videoPath: src, durationSec: 2, title: "t", script: "s", ffmpegPath: "ffmpeg", env: { AGENTS_API_KEY: "k" } });
  assert.equal(r.hold, false);
  assert.ok(sent.contents[0].parts[0].inline_data.data.length > 1000);
  assert.equal(fs.existsSync(`${src}.review.mp4`), false);
  // خطایِ مدل → نگه‌داشتن
  globalThis.fetch = async () => ({ ok: false, status: 429, json: async () => ({}) });
  const f = await m.reviewVideo({ videoPath: src, durationSec: 2, ffmpegPath: "ffmpeg", env: { AGENTS_API_KEY: "k" } });
  assert.equal(f.hold, true);
}
fs.rmSync(dir, { recursive: true, force: true });
console.log("videoReview: همه‌ی تست‌ها گذشت");
