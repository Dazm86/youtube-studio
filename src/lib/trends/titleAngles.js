// ۲۰۲۶-۱۲-۲۰ — سه عنوانِ پیشنهادیِ متفاوت (سؤال/لیست/داستان)؛ ورودیِ ناقص یا
// مشکوک نادیده گرفته می‌شه.
export function sanitizeTitleAngles(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const a of raw) {
    const title = String(a?.title || '').replace(/\s+/g, ' ').trim().slice(0, 100);
    const style = String(a?.style || '').toLowerCase().replace(/[^a-z-]/g, '').slice(0, 20) || 'other';
    if (title.length < 8 || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    out.push({ style, title });
    if (out.length >= 3) break;
  }
  return out;
}

