import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = path.join(os.tmpdir(), `allow-${process.pid}.mjs`);
fs.copyFileSync(new URL("../src/lib/auth/allowlist.js", import.meta.url), tmp);
const { isAllowedEmail, isChannelOwner } = await import(tmp);
fs.unlinkSync(tmp);

assert.equal(isAllowedEmail("MinecraftBot286@gmail.com", {}), true);
assert.equal(isAllowedEmail("daavoodzamzam@gmail.com", {}), true);
for (const e of ["x@gmail.com", "", null, undefined]) assert.equal(isAllowedEmail(e, {}), false);
assert.equal(isAllowedEmail("a@b.com", { ALLOWED_EMAILS: " A@b.com , c@d.com" }), true);
assert.equal(isAllowedEmail("daavoodzamzam@gmail.com", { ALLOWED_EMAILS: "a@b.com" }), false);
assert.equal(isChannelOwner("minecraftbot286@gmail.com", {}), true);
assert.equal(isChannelOwner("daavoodzamzam@gmail.com", {}), false);
console.log("allowlist: همه‌ی تست‌ها گذشت");
