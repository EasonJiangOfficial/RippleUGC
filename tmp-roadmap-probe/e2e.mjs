import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium", headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 1600 }, storageState: "tmp-roadmap-probe/admin.json" });
const p = await ctx.newPage();
p.on("pageerror", (e) => console.log("PERR:", String(e).slice(0,600)));
p.on("console", (m) => { if (m.type()==="error") console.log("CERR:", m.text().slice(0,250)); });
p.on("response", (r) => { const u=r.url(); if ((u.includes("/api/")||u.includes("amazonaws")) && r.status()>=400) console.log("HTTP", r.status(), u.slice(0,140)); });
const log = (...a) => console.log("::", ...a);

await p.goto("http://localhost:3000/admin?tab=creator-roadmap", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(9000);
const row = p.locator('[data-testid="creator-roadmap-row-publish"]');
await row.locator('button[title="Edit step"]').click();
await p.waitForTimeout(1500);

// 1. title / description / href
await row.locator('[data-testid="creator-roadmap-publish-title"]').fill("Publish your first video (E2E)");
await row.locator('[data-testid="creator-roadmap-publish-description"]').fill("E2E description edit — watch the clip and read the PDF.");
await row.locator('[data-testid="creator-roadmap-publish-href"]').fill("/posts/create?e2e=1");
log("fields set");

// 2. video upload
await row.locator('[data-testid="lesson-video-input"]').setInputFiles("tmp-roadmap-probe/roadmap-test.mp4");
for (let i = 0; i < 60; i++) {
  await p.waitForTimeout(1000);
  const t = await row.innerText();
  if (/Replace|Video attached|Remove/i.test(t) && !/Uploading|%/.test(t)) break;
}
log("after video:", (await row.innerText()).replace(/\n+/g,"|").slice(0,400));

// 3. pdf upload
await row.locator('[data-testid="lesson-pdf-input"]').setInputFiles("tmp-roadmap-probe/roadmap-test.pdf");
for (let i = 0; i < 60; i++) {
  await p.waitForTimeout(1000);
  const t = await row.innerText();
  if (!/Uploading|\d+%/.test(t)) break;
}
await p.waitForTimeout(3000);
log("after pdf:", (await row.innerText()).replace(/\n+/g,"|").slice(0,500));

// 4. link
await row.locator('[data-testid="creator-roadmap-publish-link-label"]').fill("Ripple docs");
await row.locator('[data-testid="creator-roadmap-publish-link-url"]').fill("https://example.com/e2e-roadmap-link");
await row.getByRole("button", { name: "Add link" }).click();
await p.waitForTimeout(4000);
log("after link:", (await row.innerText()).replace(/\n+/g,"|").slice(0,600));

// 5. notes
await row.locator('[data-testid="creator-roadmap-publish-notes"]').fill("E2E notes body for the publish step.");
await row.getByRole("button", { name: "Save notes" }).click();
await p.waitForTimeout(4000);
log("after notes:", (await row.innerText()).replace(/\n+/g,"|").slice(0,600));

await p.screenshot({ path: "tmp-roadmap-probe/e2e-before-save.png", fullPage: true });

// 6. Save roadmap
await p.getByRole("button", { name: /Save roadmap/i }).click();
await p.waitForTimeout(6000);
log("page after save:", (await p.locator("body").innerText()).replace(/\n+/g,"|").slice(0,900));
await p.screenshot({ path: "tmp-roadmap-probe/e2e-after-save.png", fullPage: true });
await b.close();
