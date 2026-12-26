// ابزارهایِ بیرونیِ ایجنت‌ها — همه فقط-خواندنی.
import { getRefreshToken } from "../db/index.js";
import { refreshAccessToken } from "../auth/authOptions.js";
import { isSafeRepoPath } from "./catalog.js";
import { listReviews } from "../review/db.js";

const fn = (name, description, properties = {}, required = []) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

export const EXTRA_TOOLS = [
  fn("web_search", "جستجو در وب", { query: { type: "string" } }, ["query"]),
  fn("get_youtube_channel", "آمارِ کانال و آخرین ویدیوها (شامل خصوصی/زمان‌بندی‌شده)"),
  fn("get_video_comments", "کامنت‌های یک ویدیو", { videoId: { type: "string" } }, ["videoId"]),
  fn("get_video_reviews", "گزارشِ بررسیِ آخرین ویدیوها"),
  fn("list_repo_files", "لیستِ فایل‌های کدِ پروژه", { folder: { type: "string" } }),
  fn(
    "read_repo_file",
    "خوندنِ یک فایلِ پروژه (هر بار یک تکه؛ برای ادامه offset بده)",
    { path: { type: "string" }, offset: { type: "number" } },
    ["path"]
  ),
];

async function getJSON(url, options, label) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${label} خطای ${res.status}`);
  return data;
}

async function youtube(path) {
  const refreshToken = await getRefreshToken();
  if (!refreshToken) throw new Error("کانال وصل نیست؛ با حساب اصلی دوباره وارد شو");
  const token = await refreshAccessToken({ refreshToken });
  if (!token.accessToken) throw new Error("تمدیدِ توکنِ یوتیوب شکست خورد");
  return getJSON(
    `https://www.googleapis.com/youtube/v3/${path}`,
    { headers: { Authorization: `Bearer ${token.accessToken}` } },
    "YouTube"
  );
}

function github(path) {
  const token = process.env.GITHUB_TOKEN || process.env.GITHUB_PAT;
  if (!token) throw new Error("GITHUB_TOKEN تنظیم نشده");
  const owner = process.env.GITHUB_REPOSITORY_OWNER || "Dazm86";
  const repo = process.env.GITHUB_REPOSITORY_NAME || "youtube-studio";
  return getJSON(
    `https://api.github.com/repos/${owner}/${repo}${path}`,
    { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" } },
    "GitHub"
  );
}

export const EXTRA_EXECUTORS = {
  web_search: async ({ query } = {}) => {
    const key = process.env.TAVILY_API_KEY;
    if (!key) throw new Error("TAVILY_API_KEY تنظیم نشده؛ جستجوی وب در دسترس نیست");
    const data = await getJSON(
      "https://api.tavily.com/search",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query: String(query || "").slice(0, 300), search_depth: "basic", max_results: 5 }),
      },
      "Tavily"
    );
    return (data.results || []).map((r) => ({ title: r.title, url: r.url, content: String(r.content || "").slice(0, 800) }));
  },

  get_youtube_channel: async () => {
    const ch = (await youtube("channels?part=snippet,statistics,contentDetails&mine=true")).items?.[0];
    if (!ch) throw new Error("کانالی پیدا نشد");
    const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
    const list = await youtube(`playlistItems?part=contentDetails&maxResults=10&playlistId=${uploads}`);
    const ids = (list.items || []).map((i) => i.contentDetails.videoId).join(",");
    const videos = ids ? (await youtube(`videos?part=snippet,statistics,status&id=${ids}`)).items : [];
    return {
      channel: { title: ch.snippet.title, ...ch.statistics },
      videos: videos.map((v) => ({
        id: v.id, title: v.snippet.title, publishedAt: v.snippet.publishedAt,
        privacy: v.status?.privacyStatus, ...v.statistics,
      })),
    };
  },

  get_video_comments: async ({ videoId } = {}) => {
    if (!/^[\w-]{11}$/.test(String(videoId || ""))) throw new Error("videoId نامعتبره");
    const data = await youtube(`commentThreads?part=snippet&maxResults=20&order=relevance&videoId=${videoId}`);
    return (data.items || []).map((c) => {
      const s = c.snippet.topLevelComment.snippet;
      return { text: String(s.textOriginal || "").slice(0, 300), likes: s.likeCount };
    });
  },

  get_video_reviews: async () =>
    (await listReviews(10)).map((r) => ({ videoId: r.video_id, title: r.title, status: r.status, report: r.report })),

  list_repo_files: async ({ folder } = {}) => {
    const data = await github("/git/trees/HEAD?recursive=1");
    const prefix = String(folder || "").replace(/^\/+|\/+$/g, "");
    return (data.tree || [])
      .filter((f) => f.type === "blob" && isSafeRepoPath(f.path) && (!prefix || f.path.startsWith(`${prefix}/`)))
      .map((f) => f.path)
      .filter((p) => !/\.(png|jpe?g|mp3|mp4|woff2?|ttf|ico|zip)$/i.test(p))
      .slice(0, 250);
  },

  read_repo_file: async ({ path, offset = 0 } = {}) => {
    if (!isSafeRepoPath(path)) throw new Error("خوندنِ این فایل مجاز نیست");
    const data = await github(`/contents/${path.split("/").map(encodeURIComponent).join("/")}`);
    if (!data.content) throw new Error("فایل متنی نیست یا خیلی بزرگه");
    const text = Buffer.from(data.content, "base64").toString("utf8");
    const start = Math.max(0, Number(offset) || 0);
    return { path, totalLength: text.length, offset: start, text: text.slice(start, start + 4500) };
  },
};
