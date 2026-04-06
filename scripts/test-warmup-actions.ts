/**
 * Test each warmup bot action individually on Instagram Reels.
 * Usage: ENGAGEMENT_HEADLESS=false npx dotenv -e .env.local -- npx tsx scripts/test-warmup-actions.ts [action]
 * Actions: scroll, like, comment, follow, share, all
 */
import { chromium, type Page } from "playwright";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";

const action = process.argv[2] ?? "all";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function setup() {
  const account = await prisma.connectedAccount.findFirst({
    where: { platform: "INSTAGRAM", username: "writingwitheason" },
  });
  if (!account) throw new Error("No account found");
  const cookies = JSON.parse(decrypt(account.browserCookies!));

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await context.addCookies(cookies);
  const page = await context.newPage();

  console.log("Navigating to Reels...");
  await page.goto("https://www.instagram.com/reels/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await sleep(3000);

  // Dismiss popups
  for (const text of ["Not now", "Not Now"]) {
    try {
      const el = page.getByText(text, { exact: true }).first();
      if (await el.isVisible({ timeout: 1000 })) {
        await el.click();
        console.log(`Dismissed: "${text}"`);
        await sleep(800);
      }
    } catch {}
  }
  try {
    const close = page.locator('[aria-label="Close"]').first();
    if (await close.isVisible({ timeout: 500 })) {
      await close.click();
      console.log("Dismissed: close button");
      await sleep(500);
    }
  } catch {}

  await sleep(2000);
  console.log("Ready on Reels feed\n");

  return { browser, page };
}

async function testScroll(page: Page) {
  console.log("=== TEST: SCROLL ===");
  for (let i = 1; i <= 3; i++) {
    console.log(`Scrolling to Reel #${i + 1}...`);
    await page.evaluate(() => {
      const articles = document.querySelectorAll("article");
      if (articles.length > 1) {
        const currentIdx = Array.from(articles).findIndex((el) => {
          const rect = el.getBoundingClientRect();
          return rect.top >= -50 && rect.top <= 50;
        });
        const nextIdx = Math.min(currentIdx + 1, articles.length - 1);
        articles[nextIdx >= 0 ? nextIdx : 1]?.scrollIntoView({ behavior: "smooth" });
      } else {
        window.scrollBy({ top: window.innerHeight, behavior: "smooth" });
      }
    });
    await sleep(2000);
    console.log(`  → Scrolled to Reel #${i + 1} ✓`);
  }
  console.log("Scroll test done\n");
}

async function testLike(page: Page) {
  console.log("=== TEST: LIKE ===");
  await sleep(2000);
  const likeBtn = page.locator('svg[aria-label="Like"], [aria-label="Like"]').first();
  const visible = await likeBtn.isVisible({ timeout: 2000 }).catch(() => false);
  console.log(`  Like button visible: ${visible}`);
  if (visible) {
    await likeBtn.click({ timeout: 2000 });
    console.log("  → Liked ✓");
    await sleep(1500);
  } else {
    console.log("  → Like button not found ✗");
  }
  console.log("Like test done\n");
}

async function testComment(page: Page) {
  console.log("=== TEST: COMMENT ===");
  await sleep(1000);

  // Click comment icon
  const commentIcon = page.locator('svg[aria-label="Comment"], [aria-label="Comment"]').first();
  const iconVisible = await commentIcon.isVisible({ timeout: 2000 }).catch(() => false);
  console.log(`  Comment icon visible: ${iconVisible}`);
  if (iconVisible) {
    await commentIcon.click({ timeout: 2000 });
    console.log("  → Clicked comment icon");
    await sleep(1500);
  }

  // Find comment input
  const commentInput = page.locator('textarea[aria-label="Add a comment…"], textarea[placeholder="Add a comment…"], textarea').first();
  const inputVisible = await commentInput.isVisible({ timeout: 2000 }).catch(() => false);
  console.log(`  Comment input visible: ${inputVisible}`);
  if (inputVisible) {
    await commentInput.click();
    await sleep(300);
    await commentInput.fill("🔥🔥🔥");
    console.log("  → Filled comment text");
    await sleep(500);

    // Look for Post button
    const postBtn = page.locator('div[role="button"]:has-text("Post"), button:has-text("Post")').first();
    const postVisible = await postBtn.isVisible({ timeout: 1500 }).catch(() => false);
    console.log(`  Post button visible: ${postVisible}`);
    if (postVisible) {
      // Don't actually post — just confirm it's there
      console.log("  → Post button found (not clicking to avoid spamming) ✓");
    }
    // Clear the input
    await commentInput.fill("");
    await page.keyboard.press("Escape");
    await sleep(500);
  } else {
    console.log("  → Comment input not found ✗");
  }
  console.log("Comment test done\n");
}

async function testFollow(page: Page) {
  console.log("=== TEST: FOLLOW ===");
  await sleep(1000);
  const followBtn = page.locator('button:has-text("Follow")').first();
  const visible = await followBtn.isVisible({ timeout: 2000 }).catch(() => false);
  console.log(`  Follow button visible: ${visible}`);
  if (visible) {
    // Don't actually follow — just confirm it's there
    console.log("  → Follow button found (not clicking to avoid following random accounts) ✓");
  } else {
    console.log("  → Follow button not found (may already be following) ✗");
  }
  console.log("Follow test done\n");
}

async function testShare(page: Page) {
  console.log("=== TEST: SHARE / COPY LINK ===");
  await sleep(1000);

  const shareBtn = page.locator('svg[aria-label="Share"], [aria-label="Share Post"], [aria-label="Send"]').first();
  const visible = await shareBtn.isVisible({ timeout: 2000 }).catch(() => false);
  console.log(`  Share button visible: ${visible}`);
  if (visible) {
    await shareBtn.click({ timeout: 2000 });
    console.log("  → Clicked share button");
    await sleep(1500);

    // Take a screenshot of the share menu so we can see what's there
    await page.screenshot({ path: "/tmp/share-menu.png" });
    console.log("  → Screenshot saved to /tmp/share-menu.png");

    // Look for Copy link
    const copyLink = page.getByText("Copy link", { exact: false }).first();
    const copyVisible = await copyLink.isVisible({ timeout: 2000 }).catch(() => false);
    console.log(`  "Copy link" visible: ${copyVisible}`);

    if (copyVisible) {
      await copyLink.click();
      console.log("  → Clicked Copy link ✓");
      await sleep(1000);
    } else {
      // Log all visible text in the share menu
      const menuText = await page.evaluate(() => {
        const elements = document.querySelectorAll('[role="dialog"] *, [role="menu"] *, [role="listbox"] *');
        const texts: string[] = [];
        elements.forEach((el) => {
          const t = (el as HTMLElement).innerText?.trim();
          if (t && t.length < 50 && !texts.includes(t)) texts.push(t);
        });
        return texts.slice(0, 20);
      });
      console.log("  → Share menu items:", menuText);
      console.log("  → Copy link not found ✗");
    }

    // Close share menu
    await page.keyboard.press("Escape");
    await sleep(500);
  } else {
    console.log("  → Share button not found ✗");
  }
  console.log("Share test done\n");
}

async function main() {
  const { browser, page } = await setup();

  try {
    if (action === "scroll" || action === "all") await testScroll(page);
    if (action === "like" || action === "all") await testLike(page);
    if (action === "comment" || action === "all") await testComment(page);
    if (action === "follow" || action === "all") await testFollow(page);
    if (action === "share" || action === "all") await testShare(page);

    console.log("=== ALL TESTS COMPLETE ===");
  } catch (err: any) {
    console.error("TEST ERROR:", err.message);
  }

  console.log("Browser stays open for 60s...");
  await sleep(60000);
  await browser.close();
  await prisma.$disconnect();
}

main();
