import { chromium } from "playwright";
const BASE = "http://localhost:3477";
const PATHS = ["/", "/login", "/dashboard", "/campaigns", "/posts/create", "/settings", "/editing"];
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
for (const theme of ["light", "dark"]) {
  for (const p of PATHS) {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 }, storageState: "/tmp/shot-state/e2e_test_example_com.json" });
    await ctx.addInitScript((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme);
    const page = await ctx.newPage();
    const r = await page.goto(BASE + p, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    const st = await page.evaluate(() => ({
      dark: document.documentElement.classList.contains("dark"),
      bg: getComputedStyle(document.body).backgroundColor,
      url: location.pathname,
      err: !!document.body.textContent.match(/Application error|Internal Server Error|Unhandled Runtime/),
    }));
    const okTheme = st.dark === (theme === "dark");
    console.log(`${r.status()}  ${theme.padEnd(5)} ${p.padEnd(16)} -> ${st.url.padEnd(16)} dark=${st.dark} bg=${st.bg} ${okTheme ? "" : "!!THEME"} ${st.err ? "!!ERROR" : ""}`);
    await ctx.close();
  }
}
await b.close();
