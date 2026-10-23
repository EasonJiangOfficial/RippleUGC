import { chromium } from "playwright";
const b = await chromium.launch({ executablePath: "/Applications/Chromium.app/Contents/MacOS/Chromium" });
for (const email of ["easonjiangabc@gmail.com", "editor@ripple.local"]) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  await p.goto("http://localhost:3000/login", { waitUntil: "domcontentloaded" });
  await p.waitForSelector('input[type="email"]', { timeout: 60000 });
  await p.fill('input[type="email"]', email);
  await p.fill('input[type="password"]', "ripple123");
  await p.click('button[type="submit"]');
  await p.waitForTimeout(7000);
  console.log(`${email} -> ${p.url()}`);
  await p.close();
}
await b.close();
