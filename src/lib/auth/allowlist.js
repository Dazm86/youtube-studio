// فقط این ایمیل‌ها اجازه‌ی ورود دارن. env به اسمِ ALLOWED_EMAILS (جدا با کاما)
// اگه تنظیم بشه جایِ این لیست رو می‌گیره. بدونِ import (تست با node خالی).
const DEFAULT_ALLOWED = ["minecraftbot286@gmail.com", "daavoodzamzam@gmail.com"];

export function isAllowedEmail(email, env = process.env) {
  const fromEnv = String(env.ALLOWED_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  const list = fromEnv.length ? fromEnv : DEFAULT_ALLOWED;
  return list.includes(String(email || "").trim().toLowerCase());
}

// فقط ورودِ این حساب توکنِ آپلودِ خودکار رو ذخیره می‌کنه (env: CHANNEL_OWNER_EMAIL)
export function isChannelOwner(email, env = process.env) {
  const owner = String(env.CHANNEL_OWNER_EMAIL || "minecraftbot286@gmail.com").trim().toLowerCase();
  return String(email || "").trim().toLowerCase() === owner;
}
