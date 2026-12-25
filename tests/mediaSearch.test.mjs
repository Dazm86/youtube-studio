// تستِ جستجویِ رسانه با fetch ساختگی (بدونِ شبکه و node_modules)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = path.join(os.tmpdir(), `mediaSearch-${process.pid}.mjs`);
fs.copyFileSync(new URL("../src/lib/media/search.js", import.meta.url), tmp);
const m = await import(tmp);
fs.unlinkSync(tmp);

assert.equal(m.needsTranslation("جنگل مه آلود"), true);
assert.equal(m.needsTranslation("café at dawn 2"), false);

for (const ok of ["CC0", "Public domain", "CC BY 4.0"]) assert.equal(m.isAllowedLicense(ok), true, ok);
for (const no of ["CC BY-SA 4.0", "CC BY-NC 2.0", "CC BY-ND 3.0", "GFDL", ""]) assert.equal(m.isAllowedLicense(no), false, no);

// فیلترِ مدت، عکس و موردِ بدونِ مدت رو حذف نمی‌کنه
const items = [{ kind: "image" }, { kind: "video" }, { kind: "video", durationSec: 60 }];
assert.equal(m.filterItems(items, { duration: "short" }).length, 2);
assert.equal(m.filterItems([{ width: 100, height: 200 }, { width: 200, height: 100 }, {}], { orientation: "portrait" }).length, 2);

// خطایِ عبارتِ اول، عبارتِ دوم رو متوقف نمی‌کنه؛ کلیدِ نبوده گزارش می‌شه
const fakeFetch = async (url) => {
  if (url.includes("query=bad")) return { ok: false, status: 500, text: async () => "boom" };
  const data = { photos: [{ id: 1, src: { medium: "m", large2x: "l" }, url: "p", width: 100, height: 200 }] };
  return { ok: true, status: 200, text: async () => JSON.stringify(data) };
};
const r = await m.searchMedia({ queries: ["bad", "good"], sources: ["pexels", "pixabay"] }, { pexels: "k" }, fakeFetch);
assert.equal(r.items.length, 1);
assert.equal(r.states.find((s) => s.source === "pixabay").ok, false);

// Commons: فقط مجوزهایِ مجاز
const page = (id, lic) => ({ pageid: id, index: id, title: "File:x.jpg", imageinfo: [{ url: `u${id}`, extmetadata: { LicenseShortName: { value: lic }, Artist: { value: "<a>Ann</a>" } } }] });
const commonsFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ query: { pages: { 1: page(1, "CC BY-SA 4.0"), 2: page(2, "CC0") } } }) });
const c = await m.searchMedia({ queries: ["forest"], sources: ["commons"] }, {}, commonsFetch);
assert.deepEqual(c.items.map((i) => [i.id, i.author]), [["commons-2", "Ann"]]);
assert.match(m.buildCredit(c.items[0]), /^Photo by Ann \(Wikimedia Commons, CC0\)/);

console.log("mediaSearch: همه‌ی تست‌ها گذشت");
