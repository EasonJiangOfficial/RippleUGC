import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium", headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 1400 }, storageState: "tmp-roadmap-probe/admin.json" });
const p = await ctx.newPage();
await p.goto("http://localhost:3000/admin?tab=creator-roadmap", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(9000);
// Detach + reset every override through the UI's own Discard/Reset is fiddly; do it
// through the same two APIs the tab uses, from the admin page so the scope header applies.
const out = await p.evaluate(async (lessonId) => {
  const settings = await (await fetch("/api/admin/settings")).json();
  const saved = settings.creatorRoadmapOverrides;
  const res = await fetch("/api/admin/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ creatorRoadmapOverrides: {}, creatorRoadmapOverridesBaseline: saved }),
  });
  const del = await fetch(`/api/community/courses/lessons/${lessonId}`, {
    method: "DELETE",
    headers: { "x-admin-platform-scope": "1" },
  });
  return { patch: res.status, del: del.status };
}, "cmtarii9b00049k7b3nturmlc");
console.log(out);
await b.close();
