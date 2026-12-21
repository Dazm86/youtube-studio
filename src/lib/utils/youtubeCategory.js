// ۲۰۲۶-۱۲-۲۱ — دسته‌بندیِ ویدیو روی یوتیوب. قبلاً snippet.categoryId اصلاً ست
// نمی‌شد و یوتیوب ویدیوی mindfulness رو «Gaming» ثبت کرد (دیده شد). پیش‌فرض
// Education (۲۷)؛ YOUTUBE_CATEGORY_ID با هر idِ عددیِ معتبر (مثلاً 26 = Howto & Style،
// 22 = People & Blogs) عوضش می‌کنه. ورودیِ نامعتبر → پیش‌فرض.
export const DEFAULT_CATEGORY_ID = "27";

export function resolveCategoryId(env = process.env) {
  const raw = String(env.YOUTUBE_CATEGORY_ID ?? "").trim();
  return /^\d{1,3}$/.test(raw) ? raw : DEFAULT_CATEGORY_ID;
}
