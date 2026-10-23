import { login, OUT } from "./lib.mjs";

const MARKER = process.env.MARKER || "";
const NOTES = "VERIFY-NOTES-marker-body";
const LINK_URL = "https://example.com/verify-roadmap";

for (const email of ["owner@ripple.local", "max@ripple.local"]) {
  let browser;
  try {
    const s = await login(email);
    browser = s.browser;
    const page = s.page;
    const r = await page.goto("http://localhost:3000/roadmap", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(6000);
    const txt = await page.evaluate(() => document.body.innerText);
    const html = await page.content();
    console.log("=== " + email + " ===");
    console.log("  status", r && r.status(), "final url", page.url());
    console.log("  sees MARKER title:", MARKER ? txt.includes(MARKER) : "n/a");
    console.log("  sees NOTES:", txt.includes(NOTES));
    console.log("  sees LINK:", html.includes(LINK_URL));
    console.log("  sees 'Publish your first video':", txt.includes("Publish your first video"));
    console.log("  text:", txt.replace(/\s+/g, " ").slice(0, 900));
    await page.screenshot({ path: OUT + "07-roadmap-" + email.split("@")[0] + ".png", fullPage: false });
  } catch (e) {
    console.log("=== " + email + " === ERROR: " + e.message.slice(0, 400));
  } finally {
    if (browser) await browser.close();
  }
}
