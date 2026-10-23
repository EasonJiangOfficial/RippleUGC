import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
const output = "/private/tmp/ripple-deal-account-sets-ui";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    page.on("pageerror", error => console.log("Page error:", error.stack));
    await page.goto(`${process.env.QA_ORIGIN}/review/harness/drive-deal-picker?world=multiple`);
    await page.getByRole("combobox").first().click();
    await page.getByRole("option", { name: /Sleep Gummies/ }).click();
    await page.getByRole("combobox", { name: "Drive folder", exact: true }).waitFor().catch(async error => { console.log((await page.locator("body").innerText()).slice(0, 2500)); await page.screenshot({ path: `${output}/failure-${width}.png`, fullPage: true }); throw error; });
    await page.getByRole("combobox", { name: "Drive folder", exact: true }).click();
    await page.getByRole("option", { name: "Second channel · Ready", exact: true }).click();
    await page.getByText("Settings and posting accounts apply to this folder only.").waitFor();
    await page.getByRole("option").first().waitFor({ state: "hidden" });
    await page.screenshot({ animations: "disabled", path: `${output}/drive-folders-${width}.png`, fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    if (overflow) throw new Error(`Horizontal overflow at ${width}px`);
    console.log(JSON.stringify({ width, folder: await page.getByRole("combobox", { name: "Drive folder", exact: true }).innerText(), horizontalOverflow: overflow }));
    await page.close();
  }
} finally { await browser.close(); }
