/**
 * UGC Bloom creator-side Playwright scraper.
 *
 * The user is a UGC creator submitting their videos to a brand's campaign.
 * This scraper:
 *  1. Logs in to UGC Bloom as a creator
 *  2. Navigates to a brand campaign page and submits a Google Drive link
 *  3. Can also check the status of previously submitted Drive links
 *
 * Fragility warning: selectors are best-effort. If UGC Bloom updates their UI,
 * selectors will need updating.
 */
import { chromium } from "playwright";

export interface CreatorSubmissionStatus {
  driveUrl: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  submissionId: string | null;
}

/**
 * Submit a Google Drive link to a brand's UGC Bloom campaign page.
 * Returns the submission ID if detectable, otherwise uses the driveUrl as identifier.
 */
export async function submitDriveLinkToUgcBloom(
  email: string,
  password: string,
  campaignUrl: string,
  driveUrl: string
): Promise<{ submissionId: string }> {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  });
  const page = await context.newPage();

  try {
    // 1. Sign in as creator
    await page.goto("https://ugcbloom.com/sign-in", {
      waitUntil: "networkidle",
      timeout: 30_000,
    });

    // Clerk auth — email first, then password on next step
    await page.fill('input[name="identifier"], input[type="email"]', email);
    await page.click('button[type="submit"], button:has-text("Continue")');
    await page.waitForTimeout(1000);

    await page.fill('input[name="password"], input[type="password"]', password);
    await page.click(
      'button[type="submit"], button:has-text("Continue"), button:has-text("Sign in")'
    );
    await page.waitForURL((url) => !url.toString().includes("sign-in"), {
      timeout: 15_000,
    });

    // 2. Navigate to the brand campaign page
    await page.goto(campaignUrl, { waitUntil: "networkidle", timeout: 30_000 });

    // 3. Find and click the "Apply" / "Submit" / "Add Video" button
    const applyBtn = page.locator(
      'button:has-text("Apply"), button:has-text("Submit"), button:has-text("Add Video"), button:has-text("Submit Video"), a:has-text("Apply Now")'
    );
    if (await applyBtn.first().isVisible({ timeout: 5_000 }).catch(() => false)) {
      await applyBtn.first().click();
      await page.waitForTimeout(1000);
    }

    // 4. Find a Drive URL input and fill it in
    const driveInput = page.locator(
      'input[placeholder*="drive"], input[placeholder*="Google Drive"], input[placeholder*="Drive link"], input[name*="drive"], input[name*="url"], input[type="url"]'
    );
    const hasDriveInput = await driveInput
      .first()
      .isVisible({ timeout: 5_000 })
      .catch(() => false);

    if (hasDriveInput) {
      await driveInput.first().fill(driveUrl);
    } else {
      // Fallback: look for any visible text input in a modal/form
      const anyInput = page.locator('input[type="text"], input[type="url"]').filter({
        has: page.locator(':visible'),
      });
      await anyInput.first().fill(driveUrl);
    }

    // 5. Submit the form
    await page.click(
      'button[type="submit"]:visible, button:has-text("Submit"):visible, button:has-text("Send"):visible, button:has-text("Apply"):visible'
    );
    await page.waitForTimeout(2000);

    // 6. Try to extract the submission ID from the confirmation or URL
    const currentUrl = page.url();
    const idMatch = currentUrl.match(/submission[s]?\/([a-zA-Z0-9_-]+)/);
    const submissionId = idMatch?.[1] ?? driveUrl;

    return { submissionId };
  } finally {
    await browser.close();
  }
}

/**
 * Check the approval status of submitted Drive links by navigating to the
 * creator's submissions page on UGC Bloom.
 *
 * Returns a map of driveUrl → status for all of the user's submissions.
 * We match by finding Drive links in each submission row.
 */
export async function checkCreatorSubmissionStatuses(
  email: string,
  password: string
): Promise<CreatorSubmissionStatus[]> {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  });
  const page = await context.newPage();

  try {
    // 1. Sign in as creator
    await page.goto("https://ugcbloom.com/sign-in", {
      waitUntil: "networkidle",
      timeout: 30_000,
    });

    await page.fill('input[name="identifier"], input[type="email"]', email);
    await page.click('button[type="submit"], button:has-text("Continue")');
    await page.waitForTimeout(1000);

    await page.fill('input[name="password"], input[type="password"]', password);
    await page.click(
      'button[type="submit"], button:has-text("Continue"), button:has-text("Sign in")'
    );
    await page.waitForURL((url) => !url.toString().includes("sign-in"), {
      timeout: 15_000,
    });

    // 2. Navigate to submissions/my work page (try common URL patterns)
    const submissionsPaths = [
      "/creator/submissions",
      "/creator/my-work",
      "/submissions",
      "/my-work",
      "/dashboard/submissions",
    ];

    let landed = false;
    for (const path of submissionsPaths) {
      await page.goto(`https://ugcbloom.com${path}`, {
        waitUntil: "networkidle",
        timeout: 15_000,
      });
      // Check if we actually got a submissions-type page (not a 404/redirect)
      const hasContent = await page
        .locator("h1, h2, [class*='submission'], [class*='work']")
        .first()
        .isVisible({ timeout: 3_000 })
        .catch(() => false);
      if (hasContent && !page.url().includes("sign-in")) {
        landed = true;
        break;
      }
    }

    if (!landed) {
      // Fallback: look for a nav link to submissions
      const navLink = page.locator(
        'a:has-text("My Work"), a:has-text("Submissions"), a:has-text("My Submissions"), nav a:has-text("Work")'
      );
      if (
        await navLink.first().isVisible({ timeout: 5_000 }).catch(() => false)
      ) {
        await navLink.first().click();
        await page.waitForLoadState("networkidle");
      }
    }

    // 3. Scrape submission statuses
    const results = await page.evaluate((): CreatorSubmissionStatus[] => {
      const statuses: CreatorSubmissionStatus[] = [];

      // Try rows/cards that contain Drive links
      const rows = document.querySelectorAll(
        "tr, li, article, [class*='submission'], [class*='card'], [class*='row'], [class*='item']"
      );

      rows.forEach((row) => {
        const driveLink = row.querySelector(
          'a[href*="drive.google.com"], a[href*="docs.google.com"]'
        ) as HTMLAnchorElement | null;

        if (!driveLink) return;

        const driveUrl = driveLink.href;

        const statusEl = row.querySelector(
          '[class*="status"], [class*="badge"], [class*="state"], [class*="label"]'
        );
        const statusText = (
          statusEl?.textContent ?? row.textContent ?? ""
        )
          .toLowerCase()
          .trim();

        let status: "PENDING" | "APPROVED" | "REJECTED" = "PENDING";
        if (statusText.includes("approved") || statusText.includes("accepted")) {
          status = "APPROVED";
        } else if (
          statusText.includes("rejected") ||
          statusText.includes("declined") ||
          statusText.includes("denied")
        ) {
          status = "REJECTED";
        }

        const idAttr =
          row.getAttribute("data-id") ??
          row.getAttribute("data-submission-id") ??
          row.getAttribute("id") ??
          null;

        statuses.push({ driveUrl, status, submissionId: idAttr });
      });

      return statuses;
    });

    return results;
  } finally {
    await browser.close();
  }
}
