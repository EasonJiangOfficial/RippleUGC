import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium", headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 1600 }, storageState: "tmp-roadmap-probe/u.json" });
const p = await ctx.newPage();
p.on("pageerror", (e) => console.log("PERR:", String(e).slice(0,500)));
await p.goto("http://localhost:3000/api/creator/onboarding-roadmap", { waitUntil: "domcontentloaded" });
const json = JSON.parse(await p.locator("body").innerText());
const pub = json.steps.find(s => s.id === "publish");
console.log("API publish step:", JSON.stringify(pub, null, 1).slice(0, 1600));

await p.goto("http://localhost:3000/posts/create", { waitUntil: "domcontentloaded" });
await p.waitForTimeout(11000);
const card = p.locator('[data-testid="onboarding-step-publish"]');
console.log("step row count:", await card.count());
if (await card.count()) {
  console.log("---- CREATOR STEP TEXT ----");
  console.log(await card.innerText());
  const media = card.locator('[data-testid^="step-media-"]');
  console.log("media block count:", await media.count());
  if (await media.count()) {
    console.log("video tags:", await media.locator("video").count(), "src ok:", (await media.locator("video").getAttribute("src").catch(()=>null))?.slice(0,80));
    await media.scrollIntoViewIfNeeded();
    await media.screenshot({ path: "tmp-roadmap-probe/creator-media.png" });
  }
}
await p.screenshot({ path: "tmp-roadmap-probe/creator-page.png", fullPage: true });
await b.close();
