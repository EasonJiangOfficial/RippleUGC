/**
 * Visual-verification harness — capture script.
 *
 * Standalone script (NOT a Playwright *test*, deliberately): the repo's
 * `playwright.config.ts` wires `globalSetup: e2e/global-setup.ts`, which
 * WRITES to the database — forbidden here (`.env.local` in the repo root
 * points at the PRODUCTION database). This script never touches
 * `playwright.config.ts` or the DB; it drives the `playwright` library
 * directly against a plain `next dev` server and a set of stubbed,
 * fixture-fed `/review/harness/*` routes (see `e2e/visual/README.md`).
 *
 * Usage (from the repo root or this worktree root):
 *   npx tsx e2e/visual/capture.ts
 *
 * Requires `next dev` to NOT already be running on the port below (the
 * script starts its own and kills it on exit). Screenshots land in
 * `e2e/visual/screenshots/` (gitignored — regenerate, don't commit images).
 */
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { readPaintedGround } from "../../lib/design/painted-ground";
import { maxPostsForMonth, projectedEarnings } from "../../lib/finances/projection";
import { buildRoutingMatrix } from "../../lib/alerts/alert-routing";

/**
 * Arbitrary, unlikely to collide with a dev server on 3000.
 *
 * Overridable because this repo is routinely worked by several agents at once
 * and a fixed port makes two concurrent harness runs fight: the second
 * `next dev` dies with EADDRINUSE while the FIRST one keeps serving, so the
 * loser silently screenshots the winner's branch. Set VISUAL_PORT to a unique
 * value when another capture may be running.
 */
const PORT = Number(process.env.VISUAL_PORT ?? 4173);
const BASE_URL = `http://localhost:${PORT}`;
const CHROMIUM_PATH = "/Applications/Chromium.app/Contents/MacOS/Chromium";
const SCREENSHOT_DIR = path.join(__dirname, "screenshots");

interface Surface {
  slug: string;
  path: string;
  /** Extra settle time (ms) beyond networkidle — SlideoutPanel-based
   *  surfaces animate in (spring transition) and need a beat to finish. */
  settleMs?: number;
  /**
   * Optional interaction to drive BEFORE the screenshot.
   *
   * Some states only exist as a result of a user action — a hover-revealed
   * control, a "Copied" confirmation, the screen after Approve. Capturing them
   * by hand-feeding a different fixture would prove the fixture renders, not
   * that the interaction produces the state. So the real control is driven.
   */
  action?: (page: Page) => Promise<void>;
  /** Skip this surface at viewports where the state cannot exist. */
  viewports?: ReadonlyArray<"desktop" | "mobile">;
  /**
   * Emulate `prefers-reduced-motion: reduce` for this surface.
   *
   * Needed because the reduced-motion branch is a genuinely DIFFERENT render,
   * not a slowed-down one — RippleLoader swaps its animated droplet for a
   * static mark — and it resolves from a media query AFTER mount, so it cannot
   * be forced by a prop or a URL parameter. Register the same path twice (with
   * and without) to capture both.
   */
  reducedMotion?: boolean;
}

/** A tiny valid file for the composer's upload step. VP8/webm, because local
 *  Chromium ships no H.264 decoder — though nothing here decodes it, the rule
 *  is worth honouring so this fixture stays reusable. */
const TINY_WEBM = Buffer.from(
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAHFTbuMU6uEFlSua1OsggEuTbuMU6uEHFO7a1OsggI+7AEAAAAAAACkAAAAAAAAAA==",
  "base64",
);

/** The Drive panel shows nothing until a deal is picked (a Radix Select, so
 * it is clicked). Then bring the TikTok settings to the top of the page. */
/** Admin > Boosted accounts harness: open the Krea deal's detail. */
async function openKreaDeal(page: Page) {
  await page.getByRole("button", { name: /Krea/ }).click();
  await page.getByTestId("deal-partner-accounts").waitFor();
}

async function pickDriveDealAndShowTikTok(page: Page) {
  await page.getByTestId("drive-campaign-select").click();
  await page.getByRole("option", { name: /Mohammed Studies/ }).click();
  await page.getByRole("button", { name: /Save Settings/ }).waitFor();
  await page.waitForTimeout(500);
  await page.getByRole("heading", { name: "TikTok settings" }).first().scrollIntoViewIfNeeded();
}

/** The deal page's income outlook, fed by the REAL month function for a deal
 *  like the owner's (created the 7th of this month, 5/day) at the harness
 *  card's $25 base pay. The harness has no session, so /api/finances is
 *  stubbed; without it the outlook renders its 401 error. */
/** Auto-ping routing harness: both brand routes answer "connected, but
 *  Discord refused the channel listing", with a saved Wins channel. */
async function stubAlertRoutingListError(page: Page): Promise<void> {
  const routing = buildRoutingMatrix(null);
  const body = {
    connected: true,
    channels: [],
    listError: "unauthorized",
    winsChannelId: "1538103069068501122",
    winsChannelName: "wins",
    routing,
  };
  await page.route("**/api/brand/messaging/discord/{alert-routing,wins-channel}", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(body) }),
  );
  await page.reload({ waitUntil: "networkidle" });
  await page.getByText("Couldn't load channels").waitFor();
}

async function stubDealOutlook(page: Page): Promise<void> {
  const now = new Date();
  const period = {
    start: new Date(now.getFullYear(), now.getMonth(), 1),
    end: new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0, -1),
  };
  const maxPosts = maxPostsForMonth({
    dailyVideos: 5,
    period,
    campaignCreatedAt: new Date(now.getFullYear(), now.getMonth(), 7, 15),
  });
  await page.route("**/api/finances**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        projection: {
          byCampaign: [
            {
              campaignId: "harness-deal",
              maxPosts,
              basePayPerPost: 25,
              projected: projectedEarnings(25, maxPosts).toNumber(),
            },
          ],
        },
      }),
    }),
  );
  await page.reload({ waitUntil: "networkidle" });
  await page.getByText(`${maxPosts} posts max × $25.00`).waitFor();
}

/**
 * Open the shared UGC deal filter (a Radix Select) and take a VIEWPORT shot
 * of the open popup inside the action (`<slug>-popup--<viewport>--<theme>.png`).
 * The runner's fullPage screenshot resizes the page, and Radix Select closes
 * on window resize, so the runner's own capture shows the popup fading out.
 */
/**
 * Open a Radix Select by its accessible name, optionally pick `option`, and
 * take a VIEWPORT shot (`<slug>--<viewport>--<theme>.png`) of the result,
 * scrolled so the trigger sits near the top. With no `option` the shot shows
 * the open popup; with one, the closed trigger after the pick.
 */
/**
 * Pick an option in an app SelectField / Radix Select (every product dropdown
 * since the 2026-10-29 select sweep; `locator.selectOption` only drives a
 * native <select>). Waits for the menu to close so the next step sees the page.
 */
async function pickSelect(
  page: Page,
  trigger: ReturnType<Page["getByTestId"]>,
  option: string | number,
) {
  await trigger.click();
  const item =
    typeof option === "number"
      ? page.getByRole("option").nth(option)
      : page.getByRole("option", { name: option, exact: true });
  await item.click();
  await page.getByRole("listbox").waitFor({ state: "detached" });
}

/**
 * Select sweep B9: shoot one dropdown CLOSED then OPEN as viewport shots
 * (`<slug>-closed--…` / `<slug>-open--…`). Viewport, not fullPage: Radix
 * closes on the runner's fullPage resize.
 */
function shootClosedOpen(
  slug: string,
  find: (page: Page) => ReturnType<Page["locator"]>,
  prep?: (page: Page) => Promise<void>,
) {
  return async (page: Page) => {
    if (prep) await prep(page);
    const trigger = find(page).first();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(300);
    const vp = (page.viewportSize()?.width ?? 0) < 768 ? "mobile" : "desktop";
    const theme = (await page.evaluate(() =>
      document.documentElement.classList.contains("dark"),
    ))
      ? "dark"
      : "light";
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${slug}-closed--${vp}--${theme}.png`) });
    await trigger.click();
    await page.getByRole("listbox").waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${slug}-open--${vp}--${theme}.png`) });
    await page.keyboard.press("Escape");
  };
}

function shootSelect(name: string, slug: string, option?: string) {
  return async (page: Page) => {
    const trigger = page.getByRole("combobox", { name });
    await trigger.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -120));
    await trigger.click();
    await page.getByRole("listbox").waitFor();
    if (option) {
      await page.getByRole("option", { name: option }).click();
      await page.getByRole("listbox").waitFor({ state: "detached" });
    }
    await page.waitForTimeout(500);
    const vp = (page.viewportSize()?.width ?? 0) < 768 ? "mobile" : "desktop";
    const theme = (await page.evaluate(() =>
      document.documentElement.classList.contains("dark"),
    ))
      ? "dark"
      : "light";
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `${slug}--${vp}--${theme}.png`),
    });
  };
}

function openDealFilter(name: string, slug: string) {
  return async (page: Page) => {
    await page.getByRole("combobox", { name }).click();
    await page.getByRole("listbox").waitFor();
    await page.waitForTimeout(500);
    const vp = (page.viewportSize()?.width ?? 0) < 768 ? "mobile" : "desktop";
    const theme = (await page.evaluate(() =>
      document.documentElement.classList.contains("dark"),
    ))
      ? "dark"
      : "light";
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `${slug}-popup--${vp}--${theme}.png`),
    });
  };
}

const SURFACES: Surface[] = [
  // ═══ The shared UGC deal filter (CampaignFilterSelect) ═══════════════════
  // Owner 2026-10-29: "it should show all ugc deals on ripple … the selector
  // ui and the popup for selection is default, it should look like the other
  // ones across the ui for dropdown". Closed and open, on the Inspiration page
  // (own deals + every live brand deal) and on the creator Videos card.
  {
    slug: "inspiration-deal-filter",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
  },
  {
    slug: "inspiration-deal-filter-open",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
    action: openDealFilter("Filter by UGC deal", "inspiration-deal-filter"),
  },
  {
    // A long brand label, closed: it must ellipsise, never clip mid-letter.
    slug: "inspiration-deal-filter-picked",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
    action: shootSelect(
      "Filter by UGC deal",
      "inspiration-deal-filter-picked-shot",
      "Lumen Skincare · Glow Serum",
    ),
  },
  {
    slug: "inspiration-deal-filter-long",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
    action: shootSelect(
      "Filter by UGC deal",
      "inspiration-deal-filter-long-shot",
      "Turbo AI Note Taker for Lectures",
    ),
  },
  {
    // Longer than the trigger's 18rem cap: ellipsis, not a mid-letter cut.
    slug: "inspiration-deal-filter-overflow",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
    action: shootSelect(
      "Filter by UGC deal",
      "inspiration-deal-filter-overflow-shot",
      "Northwind Botanicals · Glow Serum Summer Launch Partnership",
    ),
  },
  {
    // Tracked competitors' own deal picker, same dropdown as the filter.
    slug: "inspiration-panel-picker-open",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
    action: shootSelect("Choose UGC deal", "inspiration-panel-picker-open-shot"),
  },
  {
    // The Videos card's range picker, now the same dropdown as its deal filter.
    slug: "creator-videos-range-open",
    path: "/review/harness/creator-videos-grouped",
    settleMs: 600,
    action: shootSelect("Videos range", "creator-videos-range-open-shot"),
  },
  {
    slug: "creator-videos-deal-filter",
    path: "/review/harness/creator-videos-grouped",
    settleMs: 600,
  },
  {
    slug: "creator-videos-deal-filter-open",
    path: "/review/harness/creator-videos-grouped",
    settleMs: 600,
    action: openDealFilter("Videos UGC deal filter", "creator-videos-deal-filter"),
  },
  {
    // A short deal picked, closed (round 3: short and long both proven).
    slug: "inspiration-deal-filter-short",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
    action: shootSelect("Filter by UGC deal", "inspiration-deal-filter-short-shot", "Krea"),
  },
  {
    // The long pick, then the popup OPEN over it: width capped, items truncate.
    slug: "inspiration-deal-filter-long-open",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
    action: async (page) => {
      await shootSelect(
        "Filter by UGC deal",
        "inspiration-deal-filter-long-closed-shot",
        "Northwind Botanicals · Glow Serum Summer Launch Partnership",
      )(page);
      await shootSelect("Filter by UGC deal", "inspiration-deal-filter-long-open-shot")(page);
    },
  },
  {
    // V5: a REAL pointer move over an item; Radix sets data-highlighted.
    slug: "inspiration-deal-filter-hover",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
    viewports: ["desktop"],
    action: async (page) => {
      await page.getByRole("combobox", { name: "Filter by UGC deal" }).click();
      await page.getByRole("listbox").waitFor();
      await page.waitForTimeout(400);
      const box = await page.getByRole("option", { name: "Blossom AI" }).boundingBox();
      if (!box) throw new Error("Blossom AI option not found");
      await page.mouse.move(box.x + 10, box.y + box.height / 2, { steps: 5 });
      await page.waitForTimeout(300);
      const hl = await page.getByRole("option", { name: "Blossom AI" }).getAttribute("data-highlighted");
      console.log(`  [hover] Blossom AI data-highlighted=${JSON.stringify(hl)}`);
      const theme = (await page.evaluate(() =>
        document.documentElement.classList.contains("dark"),
      ))
        ? "dark"
        : "light";
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `inspiration-deal-filter-hover-shot--desktop--${theme}.png`),
      });
    },
  },
  {
    // Tracked competitors' add-source platform picker, open.
    slug: "inspiration-platform-picker-open",
    path: "/review/harness/inspiration-deal-filter",
    settleMs: 600,
    action: shootSelect("Platform", "inspiration-platform-picker-open-shot"),
  },
  // ═══ Select sweep B9 (owner 2026-10-29: "the ui need to match") ═══════════
  {
    slug: "b9-match-sort",
    path: "/review/harness/views-frozen-rows",
    settleMs: 800,
    action: shootClosedOpen("b9-match-sort", (p) => p.getByRole("combobox", { name: /^Sort .*videos$/ })),
  },
  {
    slug: "b9-add-to-planner-deal",
    path: "/review/harness/add-to-planner-slideout?case=stored-script",
    settleMs: 800,
    action: shootClosedOpen("b9-add-to-planner-deal", (p) => p.locator("#planner-campaign-select")),
  },
  {
    slug: "b9-all-creators-sort",
    // The admin-curation harness crashes in AdminPublicCreatorsCard (stale
    // fixture, not this sweep), so the B9 harness mounts the section alone.
    path: "/review/harness/select-sweep-b9",
    settleMs: 800,
    action: shootClosedOpen("b9-all-creators-sort", (p) =>
      p.getByTestId("b9-all-creators").getByRole("combobox", { name: "Sort", exact: true }),
    ),
  },
  {
    slug: "b9-popular-sort",
    path: "/review/harness/select-sweep-b9",
    settleMs: 800,
    action: shootClosedOpen("b9-popular-sort", (p) =>
      p.getByTestId("b9-popular").getByRole("combobox", { name: "Sort", exact: true }),
    ),
  },
  {
    slug: "b9-marketplace-sort",
    path: "/review/harness/select-sweep-b9",
    settleMs: 800,
    action: shootClosedOpen("b9-marketplace-sort", (p) => p.locator("#mp-sort")),
  },
  {
    // The inspiration-deal-filter harness stubs zero videos, so the grid
    // (and its creator filter) never renders there; the B9 harness has videos.
    slug: "b9-grid-filter-section",
    path: "/review/harness/select-sweep-b9",
    settleMs: 800,
    action: shootClosedOpen("b9-grid-filter-section", (p) =>
      p.getByTestId("b9-inspiration").getByRole("combobox", { name: "Filter by creator" }),
    ),
  },
  {
    // niche-grid opens on "This UGC deal" with the grid and its controls.
    slug: "b9-grid-filter-picker",
    path: "/review/harness/inspiration-picker-preview?case=niche-grid",
    settleMs: 800,
    action: shootClosedOpen("b9-grid-filter-picker", (p) => p.getByRole("combobox", { name: "Filter by creator" })),
  },
  {
    slug: "creator-videos-sort-open",
    path: "/review/harness/creator-videos-grouped",
    settleMs: 600,
    viewports: ["mobile"],
    action: shootSelect("Videos sort", "creator-videos-sort-open-shot"),
  },
  // ═══ Brand dashboard: Top videos + Latest posts deal filters ═══════════
  {
    slug: "brand-dashboard-deal-filter",
    path: "/review/harness/brand-dashboard-deal-filter",
    settleMs: 800,
  },
  {
    slug: "brand-top-videos-deal-filter-open",
    path: "/review/harness/brand-dashboard-deal-filter",
    settleMs: 800,
    action: shootSelect("Top videos UGC deal filter", "brand-top-videos-deal-filter-open-shot"),
  },
  {
    slug: "brand-latest-posts-deal-filter-picked",
    path: "/review/harness/brand-dashboard-deal-filter",
    settleMs: 800,
    action: async (page) => {
      await shootSelect(
        "Latest posts UGC deal filter",
        "brand-latest-posts-deal-filter-picked-shot",
        "Northwind Botanicals Summer Launch Partnership",
      )(page);
      await shootSelect("Latest posts UGC deal filter", "brand-latest-posts-deal-filter-open-shot")(page);
    },
  },
  // Every ChartCard header with an action slot, at 1440 AND 390: Top videos,
  // Top creators (5-tab range strip), Latest posts, Posting cadence; then the
  // platform donut tabs and the earnings tabs + month pager.
  { slug: "chart-card-actions", path: "/review/harness/chart-card-actions", settleMs: 1000 },
  { slug: "chart-card-actions-donut", path: "/review/harness/analytics-day-calendars", settleMs: 500 },
  { slug: "chart-card-actions-earnings", path: "/review/harness/finances-earnings-calendar", settleMs: 500 },
  // ═══ Trending video drops card: channels listed / listing refused ═══════
  // Owner 2026-10-22: "It doesn't show the channel." A refused listing now
  // reads "Couldn't load channels" + Retry, never an empty picker.
  ...(["channels", "list-error", "list-error-saved"] as const).map((state) => ({
    slug: `discord-trending-feed-${state}`,
    path: `/review/harness/discord-trending-feed?state=${state}`,
    settleMs: 600,
  })),
  // The Alerts page "Auto-ping routing" card, same refusal. Its brand routes
  // need a session, so they are stubbed and the page reloaded.
  {
    slug: "alert-routing-list-error",
    path: "/review/harness/alert-routing",
    settleMs: 600,
    action: (page) => stubAlertRoutingListError(page),
  },
  // ═══ Deal page: Posted Videos + the Scheduled Posts platform strip ═══════
  // The REAL deal page over a stub. single = YouTube only (one list, no tabs,
  // no platform strip); multi-unmatched opens on Unmatched; multi-groups opens
  // on Matched. Both multi cases show All | Instagram | TikTok | YouTube.
  // multi-four adds Facebook: the five-segment strip at phone width.
  ...(["single", "multi-unmatched", "multi-groups", "multi-four"] as const).map((c) => ({
    slug: `deal-videos-${c}`,
    path: `/review/harness/deal-videos/${c}`,
    settleMs: 800,
    action: async (page: Page) => {
      await page.getByRole("heading", { name: "Posted Videos" }).waitFor();
      await page.getByText("Total payout").waitFor();
    },
  })),
  // empty = YouTube connected, zero videos: one "No videos yet" line.
  {
    slug: "deal-videos-empty",
    path: "/review/harness/deal-videos/empty",
    settleMs: 800,
    action: async (page: Page) => {
      await page.getByRole("heading", { name: "Posted Videos" }).waitFor();
      await page.getByText("No videos yet").waitFor();
    },
  },
  // error = the videos list answers 500: an error line with a retry.
  {
    slug: "deal-videos-error",
    path: "/review/harness/deal-videos/error",
    settleMs: 800,
    action: async (page: Page) => {
      await page.getByRole("heading", { name: "Posted Videos" }).waitFor();
      await page.getByText("Couldn't load videos").waitFor();
    },
  },
  // ═══ Deal page: the Boosted Facebook cross-post switch ═══════════════════
  // Four states of the real BoostedAccountCards Facebook card. ON is a saved
  // choice even before the page is linked, so the status line (not a locked
  // switch) says where posts actually go.
  ...(["on-linked", "on-unlinked", "on-unknown", "off"] as const).map((state) => ({
    slug: `boosted-facebook-crosspost-${state}`,
    path: `/review/harness/boosted-facebook-crosspost-card?state=${state}`,
    settleMs: 400,
  })),
  // ═══ Composer (boosted): Facebook switch follows the UGC deal ════════════
  // U2's real PlatformsStep. on = deal ON + Page linked, no choice of its own;
  // off = this post turned it off; youtube = the title follows the caption.
  ...(["on", "off", "deal-off", "youtube"] as const).map((state) => ({
    slug: `boosted-crosspost-toggle-${state}`,
    path: `/review/harness/boosted-crosspost-toggle?state=${state}`,
    settleMs: 400,
  })),
  // ═══ Boosted Snapchat + Instagram trial reels (Swello note, 2026-10-18) ══
  ...(["snapchat", "snapchat-nofb", "snapchat-only", "snapchat-trial", "trial-on", "trial-ineligible"] as const).map((state) => ({
    slug: `boosted-snapchat-trial-reel-${state}`,
    path: `/review/harness/boosted-snapchat-trial-reel?state=${state}`,
    settleMs: 400,
  })),
  {
    slug: "boosted-snapchat-surfaces",
    path: "/review/harness/boosted-snapchat-surfaces",
    settleMs: 600,
  },
  // Refused trial reels on the real post page: at authorization, by the
  // partner, and as the answer to a confirmed warning (driven, not fed).
  ...(["not-eligible", "daily-cap"] as const).map((state) => ({
    slug: `boosted-trial-reel-refused-${state}`,
    path: `/review/harness/boosted-trial-reel-refused/harness-refused-${state}`,
    settleMs: 1200,
  })),
  {
    // The same post BEFORE the creator confirms: the warning and its control.
    slug: "boosted-trial-reel-refused-confirm-before",
    path: "/review/harness/boosted-trial-reel-refused/harness-confirm-daily-cap",
    settleMs: 1200,
  },
  {
    slug: "boosted-trial-reel-refused-confirm-daily-cap",
    path: "/review/harness/boosted-trial-reel-refused/harness-confirm-daily-cap",
    settleMs: 1200,
    action: async (page: Page) => {
      await page.getByRole("checkbox").first().click();
      await page.getByRole("button", { name: "Confirm and schedule" }).click();
      await page.waitForTimeout(1200);
    },
  },
  // ═══ Snapchat card always shown + admin Snapchat/trial reels (2026-10-19) ══
  ...(["cards-empty", "cards-attached"] as const).map((state) => ({
    slug: `boosted-snapchat-admin-${state}`,
    path: `/review/harness/boosted-snapchat-admin?state=${state}`,
    settleMs: 400,
  })),
  ...([
    ["admin-empty", "admin-empty"], ["admin-attached", "admin-attached"],
    ["admin-trial-off", "admin-attached&trial=off"], ["admin-trial-unknown", "admin-attached&trial=unknown"],
  ] as const).map(([slug, query]) => ({
    slug: `boosted-snapchat-admin-${slug}`,
    path: `/review/harness/boosted-snapchat-admin?state=${query}`,
    settleMs: 800,
    action: async (page: Page) => {
      await openKreaDeal(page);
      await page.getByText("Use existing Ripple accounts").click();
      await page.waitForTimeout(600);
    },
  })),
  {
    // The attach picker offers a Snapchat account that is on the creator.
    slug: "boosted-snapchat-admin-picker",
    path: "/review/harness/boosted-snapchat-admin?state=admin-picker",
    settleMs: 800,
    action: async (page: Page) => {
      await openKreaDeal(page);
      await pickSelect(page, page.getByLabel("Account to attach"), 1);
      await page.getByLabel("Account to attach").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(300);
    },
  },
  {
    // The partner-handle form with a Snapchat handle typed (its preview line).
    slug: "boosted-snapchat-admin-partner-handle",
    path: "/review/harness/boosted-snapchat-admin?state=admin-picker",
    settleMs: 800,
    action: async (page: Page) => {
      await openKreaDeal(page);
      await pickSelect(page, page.getByLabel("How to attach"), "Partner handle");
      await page.getByLabel("Snapchat handle").fill("kentsnaps");
      await page.getByTestId("partner-handle-rows").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(300);
    },
  },
  {
    // Detach @kenthustles: the confirm text is checked, then the after state.
    slug: "boosted-snapchat-admin-detached",
    path: "/review/harness/boosted-snapchat-admin?state=admin-attached",
    settleMs: 800,
    action: async (page: Page) => {
      await openKreaDeal(page);
      page.once("dialog", (dialog) => {
        if (!/Detach .*kenthustles/.test(dialog.message())) throw new Error(`unexpected confirm: ${dialog.message()}`);
        void dialog.accept();
      });
      await page.getByRole("button", { name: "Detach" }).last().click();
      const done = page.getByRole("status").filter({ hasText: "Detached Snapchat · @kenthustles." });
      await done.waitFor();
      await done.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(400);
    },
  },
  {
    // The calculator as an admin first sees it: Snapchat unchecked.
    slug: "boosted-snapchat-admin-calculator",
    path: "/review/harness/boosted-snapchat-admin?state=calculator",
    settleMs: 800,
  },
  {
    slug: "boosted-snapchat-admin-calculator-snapchat",
    path: "/review/harness/boosted-snapchat-admin?state=calculator",
    settleMs: 800,
    action: async (page: Page) => {
      await page.getByLabel("Snapchat").click();
      await page.getByLabel("Snapchat").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(300);
    },
  },
  {
    // Normal (API) mode with Snapchat ticked: refused (Snapchat is Boosted-only).
    slug: "boosted-snapchat-admin-calculator-native",
    path: "/review/harness/boosted-snapchat-admin?state=calculator",
    settleMs: 800,
    action: async (page: Page) => {
      await page.getByLabel("Snapchat").click();
      await page.getByLabel("Normal (API)").click();
      await page.getByRole("alert").filter({ hasText: "Snapchat" }).evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(300);
    },
  },
  { slug: "boosted-snapchat-admin-stats", path: "/review/harness/boosted-snapchat-admin?state=stats", settleMs: 1200 },
  // ═══ Snapchat that never lands + admin refund (owner 2026-10-19) ══════════
  { slug: "boosted-snapchat-not-landed", path: "/review/harness/boosted-snapchat-not-landed/harness-not-landed", settleMs: 1200 },
  { slug: "boosted-snapchat-admin-refund-before", path: "/review/harness/boosted-snapchat-not-landed/harness-admin-limited", settleMs: 1200 },
  { slug: "boosted-snapchat-not-landed-uncharged", path: "/review/harness/boosted-snapchat-not-landed/harness-not-landed-uncharged", settleMs: 1200 },
  { slug: "boosted-snapchat-admin-queued", path: "/review/harness/boosted-snapchat-not-landed/harness-admin-queued", settleMs: 1200 },
  {
    slug: "boosted-snapchat-admin-refund-after",
    path: "/review/harness/boosted-snapchat-not-landed/harness-admin-limited",
    settleMs: 1200,
    action: async (page: Page) => {
      await page.getByRole("button", { name: "Refund Snapchat credits" }).click();
      await page.getByText("Snapchat credits refunded.").waitFor();
      await page.waitForTimeout(600);
    },
  },
  { slug: "boosted-snapchat-live-email", path: "/review/harness/boosted-snapchat-live-email", settleMs: 600 },
  { slug: "boosted-deal-cost-snapchat", path: "/review/harness/boosted-deal-cost-snapchat", settleMs: 800 },
  {
    slug: "drive-snapchat",
    path: "/review/harness/drive-snapchat",
    settleMs: 700,
    action: async (page: Page) => {
      await page.getByTestId("drive-campaign-select").click();
      await page.getByRole("option", { name: /Kent Invests/ }).click();
      await page.getByRole("button", { name: /Save Settings/ }).waitFor();
      await page.waitForTimeout(500);
      await page.getByTestId("drive-snapchat-warning").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(300);
    },
  },
  // ═══ Planner slideout (boosted, deal ON, Page linked) ════════════════════
  // new = switch ON untouched; blank-draft = IG + TikTok + YouTube on a
  // target-less draft (title = filename); edit = a NULL target reads
  // "Facebook on · UGC deal setting"; edit-open = its Edit card, switch ON.
  // The settings cards sit below the fold of the slideout's own scrollport,
  // so each capture scrolls the REAL control into view first.
  ...([
    ["new", "switch", "Also post to Facebook"],
    ["blank-draft", "switch", "Also post to Facebook"],
    ["blank-draft-youtube", "textbox", "Title"],
    ["edit", "button", "Edit"],
  ] as const).map(([state, role, name]) => ({
    slug: `planner-slideout-crosspost-${state}`,
    path: `/review/harness/planner-slideout-crosspost?state=${state.replace("-youtube", "")}`,
    settleMs: 1200,
    action: async (page: Page) => {
      const target = role === "button" ? page.getByTestId("instagram-settings-edit") : page.getByRole(role, { name, exact: true });
      await target.first().evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(300);
    },
  })),
  {
    slug: "planner-slideout-crosspost-edit-open",
    path: "/review/harness/planner-slideout-crosspost?state=edit",
    settleMs: 1200,
    action: async (page) => {
      await page.getByTestId("instagram-settings-edit").click();
      const sw = page.getByRole("switch", { name: "Also post to Facebook" });
      await sw.waitFor();
      await sw.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
    },
  },
  // ═══ Wizard Step 6 (boosted): the Facebook cross-post switch ═════════════
  // ON is the default render; OFF is produced by clicking the REAL switch.
  {
    slug: "boosted-facebook-crosspost-wizard-on",
    path: "/review/harness/boosted-facebook-crosspost-wizard",
    settleMs: 600,
  },
  {
    slug: "boosted-facebook-crosspost-wizard-off",
    path: "/review/harness/boosted-facebook-crosspost-wizard",
    settleMs: 600,
    action: async (page) => {
      const sw = page.getByRole("switch", {
        name: "Cross-post boosted Instagram posts to Facebook",
      });
      await sw.click();
      await page.waitForFunction(
        () => document.querySelector('[role="switch"]')?.getAttribute("aria-checked") === "false",
      );
      // Let the track's colour transition finish, or the capture shows a
      // half-blue OFF state. Mouse off the switch so no hover tint remains.
      await page.mouse.move(0, 0);
      await page.waitForTimeout(500);
    },
  },
  // ═══ The boosted mark replaces the "Managed by the Ripple team" pill ══════
  // Owner, 2026-08-31: *"instead of managed by ripple team put the boosted tag
  // graphic on the card instead on your accounts popup"*. Both surfaces that
  // rendered that pill, so the two can be read for one visual language: the
  // Your Accounts card grid (a partner card BESIDE an ordinary "Active" one),
  // and the UGC deal page's account indicator row (`campaign-account-status`,
  // whose fixture list gained a PARTNER row for this).
  {
    slug: "accounts-boosted-mark",
    path: "/review/harness/accounts-boosted-mark",
    settleMs: 700,
  },
  // ═══ A boosted UGC deal the plan no longer covers (owner 2026-10-19) ═══
  // "naw it'll just be there but u cant post more vids unless u switch it back
  // to normal campaign": still boosted, the reason, both ways out; the switch's
  // confirm step; the unpaid-charge variant (top-up, not upgrade); and the
  // planner on that deal, which opens on Normal posting and refuses Boosted
  // with the reason once it is picked.
  ...(["deal", "confirm", "unpaid"] as const).map((state) => ({
    slug: `boosted-plan-lapse-${state}`,
    path: `/review/harness/boosted-plan-lapse?state=${state}`,
    settleMs: 1200,
  })),
  {
    slug: "boosted-plan-lapse-planner-default",
    path: "/review/harness/boosted-plan-lapse?state=planner",
    settleMs: 1200,
    action: async (page: Page) => {
      const toggle = page.getByTestId("post-rail-toggle").first();
      await toggle.waitFor({ timeout: 10_000 });
      await toggle.evaluate((el) => el.scrollIntoView({ block: "center" }));
    },
  },
  ...(["planner", "planner-unpaid"] as const).map((state) => ({
    slug: `boosted-plan-lapse-${state}`,
    path: `/review/harness/boosted-plan-lapse?state=${state}`,
    settleMs: 1200,
    action: async (page: Page) => {
      // The radio is `sr-only`; a DOM click is what a label press dispatches.
      await page.getByTestId("post-rail-toggle-BOOSTED").first().evaluate((el) => (el as HTMLInputElement).click());
      const notice = page.getByTestId("boosted-deal-uncovered");
      await notice.waitFor({ timeout: 10_000 });
      await notice.evaluate((el) => el.scrollIntoView({ block: "center" }));
      // Let the segment and account-card transitions finish before the shot.
      await page.waitForTimeout(900);
    },
  })),
  // ═══ The boosted inclusion, after the 2026-08-31 ruling ═══════════════════
  // Owner: *"For Pro Yeah limited to three boosted campaigns ... Also make sure
  // the limiting to three shows up in the UI"*. Three states on one page: below
  // the cap, AT the cap (the Max link), and MAX's unlimited — which is the one
  // that must never render as "3 of Infinity" or "3 of 0".
  {
    slug: "boosted-inclusion-cap",
    path: "/review/harness/boosted-inclusion-cap",
    settleMs: 400,
  },
  // ═══ Google Drive auto-post: the rail toggle + the daily posting hours ═══
  // Owner 2026-08-31. The panel lives inside AccountsModal behind auth, Drive
  // OAuth and a saved watch folder, so it is otherwise unseeable locally. The
  // three states are the whole ruling: a boosted deal CHOOSES, the account list
  // FOLLOWS that choice, and a normal deal is never offered it.
  {
    slug: "drive-autopost-rail-boosted",
    path: "/review/harness/drive-autopost-rail?state=boosted",
    settleMs: 700,
  },
  {
    slug: "drive-autopost-rail-normal",
    path: "/review/harness/drive-autopost-rail?state=normal",
    settleMs: 700,
  },
  {
    slug: "drive-autopost-rail-plain-campaign",
    path: "/review/harness/drive-autopost-rail?state=plain",
    settleMs: 700,
  },
  // 2026-10-17: on the Boosted rail TikTok's only choice is the account's own
  // posting defaults (native choices imported posts that could never be sent).
  // `drive-autopost-rail-boosted` above is the not-ready account (disabled);
  // this is the production folder shape with a ready account (unticked).
  {
    slug: "drive-autopost-rail-boosted-tiktok-required",
    path: "/review/harness/drive-autopost-rail?state=boosted-native",
    settleMs: 700,
    action: pickDriveDealAndShowTikTok,
  },
  {
    slug: "drive-autopost-rail-boosted-tiktok-not-ready",
    path: "/review/harness/drive-autopost-rail?state=boosted",
    settleMs: 700,
    action: pickDriveDealAndShowTikTok,
  },

  // ═══ Advisory TikTok/YouTube notice (PLATFORM_DEGRADED) ═══════════════
  // The REAL banner inside the REAL shell chrome. Two things are being
  // judged: that it reads as "two platforms are unreliable" and never as the
  // posting-paused kill switch, and that it sits IN FLOW above the sidebar
  // header and the 390px mobile menu button rather than covering them.
  {
    slug: "platform-degraded-banner",
    path: "/review/harness/app-chrome?banners=degraded",
    settleMs: 400,
  },
  {
    // The same shell with the flag unset: the row must be absent entirely.
    slug: "platform-degraded-banner-off",
    path: "/review/harness/app-chrome?banners=none",
    settleMs: 400,
  },
  // ═══ Settings → "What people see" (fix/settings-visibility-data-loss) ═══
  // The REAL AudienceVisibilityCard, loaded vs load-FAILED side by side. The
  // failed-load column is the state the data-loss bug lived in: Save must be
  // locked there, because saving the empty pre-load defaults is what wiped
  // every staff:<role>:* key. Both inner tabs are captured — the Creators tab
  // is the default, and `action` drives the REAL tab button for the other.
  {
    slug: "settings-visibility-creators",
    path: "/review/harness/settings-visibility-cards",
    settleMs: 300,
  },
  {
    slug: "settings-visibility-team-members",
    path: "/review/harness/settings-visibility-cards",
    settleMs: 300,
    action: async (page) => {
      for (const tab of await page.getByTestId("audience-tab-members").all()) {
        await tab.click();
      }
      await page.waitForTimeout(250);
    },
  },
  // ═══ Bulk plan: material + the organiser (owner, 2026-08-12) ═══════════
  // *"it should be upload your material … then theres a organzing tool that
  // assigns clips to certain videos … also wheres the auto editing toggle? The
  // flow should be different if the auto editing is on"*.
  //
  // The toggle forks screen ① into two genuinely different products, so BOTH
  // halves are captured; the organiser is captured empty and half-sorted,
  // because "the pile empties as you sort" is the whole interaction and one
  // frame of it says nothing. Every state is driven by the harness through the
  // REAL toggle, the REAL uploader and the REAL per-file selects.
  {
    slug: "batch-plan-source-auto-edit-off",
    path: "/review/harness/batch-plan?world=source",
    settleMs: 400,
  },
  {
    slug: "batch-plan-source-auto-edit-on",
    path: "/review/harness/batch-plan?world=materialOn",
    settleMs: 600,
  },
  {
    slug: "batch-plan-material-staged",
    path: "/review/harness/batch-plan?world=materialStaged",
    settleMs: 900,
  },
  {
    slug: "batch-plan-organise-empty",
    path: "/review/harness/batch-plan?world=organiseEmpty",
    settleMs: 1200,
  },
  {
    // The one with a 74-character filename in it — truncation is the only
    // thing keeping the per-file select on the card at 390px.
    slug: "batch-plan-organise",
    path: "/review/harness/batch-plan?world=organise",
    settleMs: 1800,
  },
  // ═══ Auto Poster redesign (docs/plans/auto-poster-redesign-prd.md §4) ═══
  // The REAL page (app/posts/create/page.tsx) behind stubbed transport. Every
  // state §4's Delivery section requires, driven through the real controls
  // rather than fed as separate fixtures — clicking "Plan" and then Continue
  // is what proves the step machine advances; a fixture would only prove a
  // screen renders.
  {
    slug: "auto-poster-new-video",
    path: "/review/harness/auto-poster",
    settleMs: 700,
  },
  {
    // Step ① on BOTH paths since 2026-08-02 — the campaign (owner: "the first
    // thing before attaching vids is select campaign"). Blocked until
    // answered, which is the state worth having evidence of.
    slug: "auto-poster-composer-campaign",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(300);
    },
  },
  {
    // …and the same step ANSWERED, so the selected state is on record too.
    slug: "auto-poster-composer-campaign-picked",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("radio", { name: /Glow Skincare/ }).click();
      await page.waitForTimeout(250);
    },
  },
  {
    // Post path, step ② — the uploader, now reached THROUGH the campaign.
    slug: "auto-poster-composer-post-video",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("radio", { name: /Glow Skincare/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(300);
    },
  },
  {
    // Post path, the final-video step — where "Require approval before
    // publishing" lives. Owner 2026-10-22: it opens OFF on a new post.
    slug: "auto-poster-composer-post-final-video",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("radio", { name: /Glow Skincare/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(300);
      await page.getByRole("button", { name: "Continue" }).click(); // reference -> final video
      await page.getByTestId("composer-require-approval").scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
    },
  },
  {
    // Caption AND hashtags on ONE screen (owner: "combine caption and hashtags
    // in the same phase"), with the campaign's defaults already seeded — the
    // dependency that makes the campaign-first ordering worth it.
    slug: "auto-poster-composer-caption",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("radio", { name: /Glow Skincare/ }).click();
      for (let i = 0; i < 2; i++) {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForTimeout(250);
      }
      await page.getByLabel("Caption").fill(
        "GRWM but the hook is the first three seconds",
      );
      await page.waitForTimeout(250);
    },
  },
  {
    // ONE campaign → the campaign step is DROPPED, not shown with a single
    // option. Post therefore opens on the uploader and the flow is 4 dots.
    slug: "auto-poster-composer-one-campaign",
    path: "/review/harness/auto-poster?world=oneCampaign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(300);
    },
  },
  {
    // NO campaigns → also dropped (an empty first step is a dead end), and the
    // platforms step is where that creator is told what to do instead.
    slug: "auto-poster-composer-no-campaign-platforms",
    path: "/review/harness/auto-poster?world=noCampaigns",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(250);
      for (let i = 0; i < 2; i++) {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForTimeout(250);
      }
    },
  },
  {
    // Post path, MID-FLOW — a real file through the real uploader, then two
    // real Continues, landing on the platforms step with its account picker
    // and the Advanced settings expander.
    slug: "auto-poster-composer-post-platforms",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(250);
      // The campaign is step ① now, so the ACCOUNT LIST on this screen is
      // already scoped by the time it renders — there is no picker left here.
      await page.getByRole("radio", { name: /Glow Skincare/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(250);
      await page.setInputFiles('input[type="file"]', {
        name: "grwm-hook-test.webm",
        mimeType: "video/webm",
        buffer: TINY_WEBM,
      });
      await page.waitForTimeout(600);
      for (let i = 0; i < 2; i++) {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForTimeout(250);
      }
      await page.getByRole("button", { name: /@sunnyhaul/ }).click();
      await page.waitForTimeout(250);
    },
  },
  {
    // …and the SAME step with "Advanced settings" open. TikTok's settings are
    // load-bearing rather than optional (the server refuses a TikTok target
    // without them), so the expander has to be reachable and legible.
    slug: "auto-poster-composer-post-advanced",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("radio", { name: /Glow Skincare/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(250);
      await page.setInputFiles('input[type="file"]', {
        name: "grwm-hook-test.webm",
        mimeType: "video/webm",
        buffer: TINY_WEBM,
      });
      await page.waitForTimeout(600);
      for (let i = 0; i < 2; i++) {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForTimeout(250);
      }
      await page.getByRole("button", { name: /@sunnyhaul/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("button", { name: /Advanced settings/ }).click();
      await page.waitForTimeout(500);
    },
  },
  {
    // Plan path, step ② — the reference step, which is ALWAYS SHOWN and never
    // blocks (D3). Both halves are visible here: the picker CTA and the
    // "Not sure yet? Skip this" line.
    slug: "auto-poster-composer-plan-reference",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("radio", { name: /Glow Skincare/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(300);
    },
  },
  {
    // Plan path, MID-FLOW — skipping the reference and walking to schedule,
    // which proves the optional step really is optional.
    slug: "auto-poster-composer-plan-schedule",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      // The count screen (owner, 2026-08-20: "there should be a single video
      // or batch video option"). Every capture below is the SINGLE flow.
      await page.getByRole("button", { name: /^Just one/ }).click();
      await page.waitForTimeout(250);
      // Two campaigns in the fixture, so step ① starts unanswered and blocks —
      // the real behaviour, and worth driving rather than fixturing around.
      await page.getByRole("radio", { name: /Glow Skincare/ }).click();
      await page.waitForTimeout(150);
      for (let i = 0; i < 3; i++) {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForTimeout(200);
      }
      // Platforms blocks until an account is picked — pick one, then continue.
      await page.getByRole("button", { name: /@sunnyhaul/ }).click();
      await page.waitForTimeout(150);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(300);
    },
  },
  // ═══ One or many (owner, 2026-08-20) ═══════════════════════════════════
  // *"when I hit post or plan there should be a single video or batch video
  // option just like v2"*. The count screen on BOTH paths, then the batch
  // screen each answer opens. `world=oneCampaign` so the campaign step is
  // dropped and the batch surface is one click away rather than three.
  {
    slug: "auto-poster-count-post",
    path: "/review/harness/auto-poster?world=oneCampaign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      await page.waitForTimeout(300);
    },
  },
  {
    // The Plan count screen also carries the no-editor line: the batch still
    // works, it just stops at the planner, and that is said out loud rather
    // than discovered at the end.
    slug: "auto-poster-count-plan",
    path: "/review/harness/auto-poster?world=oneCampaign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      await page.waitForTimeout(300);
    },
  },
  {
    // The organiser, EMPTY. Its two empty states are different sentences and
    // both are on screen: the tray is absent until something is dropped, and
    // the board says how to start.
    slug: "auto-poster-batch-organise-empty",
    path: "/review/harness/auto-poster?world=oneCampaign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      await page.getByRole("button", { name: /^Many at once/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(300);
    },
  },
  {
    // …and SORTED: four files across two videos, one still in the pile. The
    // leftover line and the per-video counts are the state worth evidence of.
    slug: "auto-poster-batch-organise-assigned",
    path: "/review/harness/auto-poster?world=oneCampaign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      await page.getByRole("button", { name: /^Many at once/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(300);
      await page.setInputFiles('[data-testid="batch-organise-input"]', [
        { name: "hook-take-1.webm", mimeType: "video/webm", buffer: TINY_WEBM },
        { name: "b-roll-shelf.webm", mimeType: "video/webm", buffer: TINY_WEBM },
        { name: "voiceover.webm", mimeType: "audio/webm", buffer: TINY_WEBM },
        { name: "product-still.png", mimeType: "image/png", buffer: TINY_WEBM },
      ]);
      await page.waitForTimeout(300);
      await page.getByTestId("batch-organise-new-video").click();
      await page.getByTestId("batch-organise-new-video").click();
      await page.waitForTimeout(200);
      await pickSelect(page, page.getByTestId("batch-assign-staged-1"), "Video 1");
      await pickSelect(page, page.getByTestId("batch-assign-staged-2"), "Video 1");
      await pickSelect(page, page.getByTestId("batch-assign-staged-3"), "Video 2");
      await page.waitForTimeout(300);
    },
  },
  {
    // ⛳ A REFUSED BATCH, WITH ITS ONE REASON. An empty video on the board is
    // refused as a WHOLE-batch problem by lib/planner/batch-handoff.ts, in one
    // sentence, with Continue disabled and nothing created.
    slug: "auto-poster-batch-refused",
    path: "/review/harness/auto-poster?world=oneCampaign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      await page.getByRole("button", { name: /^Many at once/ }).click();
      await page.waitForTimeout(250);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(300);
      await page.setInputFiles('[data-testid="batch-organise-input"]', [
        { name: "hook-take-1.webm", mimeType: "video/webm", buffer: TINY_WEBM },
      ]);
      await page.waitForTimeout(250);
      await page.getByTestId("batch-organise-new-video").click();
      await page.getByTestId("batch-organise-new-video").click();
      await page.waitForTimeout(200);
      await pickSelect(page, page.getByTestId("batch-assign-staged-1"), "Video 1");
      await page.waitForTimeout(300);
    },
  },
  {
    // The POST batch: finished videos, one post each, with the time every one
    // of them lands on shown on its own row.
    slug: "auto-poster-batch-queue",
    path: "/review/harness/auto-poster?world=oneCampaign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      await page.getByRole("button", { name: /^Many at once/ }).click();
      await page.waitForTimeout(250);
      await page.setInputFiles('[data-testid="batch-video-input"]', [
        { name: "monday-grwm.webm", mimeType: "video/webm", buffer: TINY_WEBM },
        { name: "tuesday-haul.webm", mimeType: "video/webm", buffer: TINY_WEBM },
        { name: "friday-review.webm", mimeType: "video/webm", buffer: TINY_WEBM },
      ]);
      await page.waitForTimeout(900);
    },
  },
  {
    // The POST batch's schedule step: one start time and ONE gap, with the
    // span it produces spelled out. Ten date pickers is the long form this
    // composer exists to replace.
    slug: "auto-poster-batch-schedule",
    path: "/review/harness/auto-poster?world=oneCampaign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      await page.getByRole("button", { name: /^Many at once/ }).click();
      await page.waitForTimeout(250);
      await page.setInputFiles('[data-testid="batch-video-input"]', [
        { name: "monday-grwm.webm", mimeType: "video/webm", buffer: TINY_WEBM },
        { name: "tuesday-haul.webm", mimeType: "video/webm", buffer: TINY_WEBM },
      ]);
      await page.waitForTimeout(900);
      for (let i = 0; i < 2; i++) {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForTimeout(250);
      }
      await page.getByRole("button", { name: /@sunnyhaul/ }).click();
      await page.waitForTimeout(200);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(400);
    },
  },
  {
    // ⛳ THE RESULTS SCREEN — one line per video. A batch that reports "done"
    // or a single red toast has thrown away the only thing the creator needs
    // to know: WHICH of the ten landed.
    slug: "auto-poster-batch-results",
    path: "/review/harness/auto-poster?world=oneCampaign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Post I have the video/ }).click();
      await page.getByRole("button", { name: /^Many at once/ }).click();
      await page.waitForTimeout(250);
      await page.setInputFiles('[data-testid="batch-video-input"]', [
        { name: "monday-grwm.webm", mimeType: "video/webm", buffer: TINY_WEBM },
        { name: "tuesday-haul.webm", mimeType: "video/webm", buffer: TINY_WEBM },
      ]);
      await page.waitForTimeout(900);
      for (let i = 0; i < 2; i++) {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.waitForTimeout(250);
      }
      await page.getByRole("button", { name: /@sunnyhaul/ }).click();
      await page.waitForTimeout(200);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForTimeout(300);
      await page.getByRole("button", { name: /Schedule 2 videos/ }).click();
      await page.waitForTimeout(900);
    },
  },
  {
    slug: "auto-poster-planner-list",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
  },
  {
    // D13: List/Calendar is now a "View" section inside the same Group & Sort
    // menu (`planner-view-control`), not a standalone button — drive the real
    // menu open, then pick the real radio item.
    slug: "auto-poster-planner-calendar",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    action: async (page) => {
      await page.getByTestId("planner-view-control").click();
      await page.getByRole("menuitemradio", { name: "Calendar" }).click();
      await page.waitForTimeout(500);
    },
  },
  // Owner 2026-10-19: "this should be above, and present on all tabs on the
  // auto poster page". The calendar sits ABOVE the tab bar on every tab. Each
  // tab is reached by CLICKING it (see auto-poster-campaigns-tab for why), and
  // the calendar must still be there after the click.
  ...([
    ["new", "New video"],
    ["planner", "Planner"],
    ["campaigns", "UGC Deals"],
  ] as const).map(([key, label]) => ({
    slug: `auto-poster-earnings-above-tabs-${key}`,
    path: "/review/harness/auto-poster?world=earnings",
    settleMs: 1200,
    action: async (page: Page) => {
      await page.getByRole("grid").first().waitFor();
      await page.getByRole("tab", { name: label }).click();
      await page.waitForTimeout(1500);
      await page.getByRole("grid").first().waitFor();
    },
  })),
  {
    // Owner 2026-10-19: "this should be on the autoposter page aswell" — the
    // REAL Finances EarningsCalendar (now above the tabs), with the planner in
    // list then calendar view.
    slug: "auto-poster-planner-earnings-list",
    path: "/review/harness/auto-poster?world=earnings&tab=planner",
    settleMs: 1200,
    action: async (page) => {
      await page.getByRole("grid").first().waitFor();
    },
  },
  {
    // Owner 2026-10-19: the stat row reads Projected income + Income earned
    // so far. Last month, so the past-month copy is on screen too.
    slug: "auto-poster-planner-earnings-prev",
    path: "/review/harness/auto-poster?world=earnings&tab=planner",
    settleMs: 1200,
    action: async (page) => {
      await page.getByRole("grid").first().waitFor();
      await page.getByRole("button", { name: "Previous month" }).click();
      await page.getByText(/^Projected for .+$/).waitFor();
      await page.getByText(/^Projected for .+$/).scrollIntoViewIfNeeded();
    },
  },
  {
    slug: "auto-poster-planner-earnings-calendar",
    path: "/review/harness/auto-poster?world=earnings&tab=planner",
    settleMs: 1200,
    action: async (page) => {
      await page.getByTestId("planner-view-control").click();
      await page.getByRole("menuitemradio", { name: "Calendar" }).click();
      await page.getByRole("grid").first().waitFor();
      await page.waitForTimeout(500);
    },
  },
  {
    // D13 — the combined menu OPEN in List mode, showing all three sections
    // (Group / Sort / View) so the new View section is visible in one shot.
    slug: "auto-poster-view-control-menu",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    action: async (page) => {
      await page.getByTestId("planner-view-control").click();
      await page.waitForTimeout(300);
    },
  },
  // ── A published post sits in Posted, and can be moved out (owner, 2026-10-17:
  // "Once a post has gone up move the post to posted status but dont force to
  // be there ... also on the slideout when you click on a post row"). ─────────
  {
    slug: "planner-published-row-posted",
    path: "/review/harness/auto-poster?world=boostedPublished&tab=planner",
    settleMs: 900,
    action: async (page) => {
      const posted = page.getByRole("button", { name: /posted/i, expanded: false });
      if (await posted.count()) await posted.first().click();
      await page.getByTestId("planner-row").first().waitFor();
      await page.mouse.move(0, 0);
      // At 390 the expanded row lands under the pointer and hover-opens the
      // phase picker; this capture is of the row, so close it.
      const stray = page.getByRole("menu", { name: "Change creative phase" });
      if (await stray.isVisible()) await page.keyboard.press("Escape");
      await stray.waitFor({ state: "hidden" });
      await page.waitForTimeout(300);
    },
  },
  {
    // After the move: the row leaves the Posted section ("dont force to be
    // there") and sits in its date section with the Feedback pill.
    slug: "planner-published-row-moved-out",
    path: "/review/harness/auto-poster?world=boostedPublished&tab=planner",
    settleMs: 900,
    action: async (page) => {
      const posted = page.getByRole("button", { name: /posted/i, expanded: false });
      if (await posted.count()) await posted.first().click();
      const row = page.getByTestId("planner-row").first();
      // Hover opens it (StatusPicker): a click after the expand-click's hover
      // already opened it would toggle it shut again.
      await row.getByRole("button", { name: /Change creative phase/ }).hover();
      const menu = page.getByRole("menu", { name: "Change creative phase" });
      await menu.waitFor();
      await menu.getByRole("menuitem", { name: /Feedback/ }).click();
      await page.locator("#date-section-posted").waitFor({ state: "detached" });
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
    },
  },
  {
    slug: "planner-published-slideout-phase-menu",
    path: "/review/harness/auto-poster?world=boostedPublished&tab=planner",
    settleMs: 900,
    action: async (page) => {
      const posted = page.getByRole("button", { name: /posted/i, expanded: false });
      if (await posted.count()) await posted.first().click();
      // The title, not the row centre: at 390 the centre is a per-platform
      // time chip, which opens its own picker instead of the slide-out.
      await page.getByTestId("planner-row").first().getByText("Boosted Facebook analytics preview").click();
      await page.getByTestId("slideout-phase-pill").waitFor();
      await page.waitForTimeout(700);
      await page.getByTestId("slideout-phase-pill").click();
      await page.getByRole("menu", { name: "Change creative phase" }).waitFor();
      await page.waitForTimeout(300);
    },
  },
  // ── A PLANNED row's slide-out (a draft with no targets: the create form)
  // carries the phase too (owner, 2026-10-17: "why am i not able to chnage the
  // status of a row in the slideout"). ───────────────────────────────────────
  {
    slug: "planner-planned-slideout-phase",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    action: async (page) => {
      await page.getByTestId("planner-row").filter({ hasText: "storytime draft" }).getByText("storytime draft").click();
      await page.getByTestId("slideout-planned-phase").waitFor();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(700);
    },
  },
  {
    slug: "planner-planned-slideout-phase-menu",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    action: async (page) => {
      await page.getByTestId("planner-row").filter({ hasText: "storytime draft" }).getByText("storytime draft").click();
      await page.getByTestId("slideout-planned-phase").waitFor();
      await page.waitForTimeout(700);
      await page.getByTestId("slideout-planned-phase").getByTestId("slideout-phase-pill").click();
      await page.getByRole("menu", { name: "Change creative phase" }).waitFor();
      await page.waitForTimeout(300);
    },
  },
  {
    // The row slide-out (D8) — everything cut from the table is adjustable in
    // here, so this is the evidence that Platforms/Reference did not vanish.
    slug: "auto-poster-row-slideout",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    action: async (page) => {
      await page.getByTestId("planner-row").first().click();
      await page.waitForTimeout(900);
    },
  },
  {
    // The accounts modal (D5/D6), opened from the header button. Top row is
    // now the "Connect account" dropdown trigger + the "Google Drive" button,
    // side by side (owner, 2026-08-03: collapsed four per-platform buttons +
    // the old "Posting source" row into these two controls).
    slug: "auto-poster-accounts-modal",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Your accounts/ }).click();
      await page.waitForTimeout(600);
    },
  },
  {
    // …the "Connect account" dropdown, open — proves all four platforms are
    // offered from one control, each with its own icon.
    slug: "auto-poster-accounts-modal-connect-menu",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Your accounts/ }).click();
      await page.waitForTimeout(500);
      await page.getByTestId("connect-account-trigger").click();
      await page.waitForTimeout(300);
    },
  },
  {
    // …and the Google Drive settings, revealed by its own top-of-modal button
    // (replaces the old pinned "Posting source" row — see #1256 history).
    slug: "auto-poster-accounts-modal-source",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Your accounts/ }).click();
      await page.waitForTimeout(500);
      await page.getByTestId("drive-source-button").click();
      await page.waitForTimeout(500);
    },
  },
  {
    // Empty state 1 — nothing connected.
    slug: "auto-poster-first-run",
    path: "/review/harness/auto-poster?world=firstRun",
    settleMs: 900,
  },
  {
    // Empty state 2 — set up, but the queue is empty.
    slug: "auto-poster-empty-queue",
    path: "/review/harness/auto-poster?world=emptyQueue&tab=planner",
    settleMs: 900,
  },

  // ═══ Owner reversals + consolidation, 2026-08-02/03 (PRD §4-rev D10-D13) ═══
  {
    // D10 — Campaigns is a tab again, mounting the REAL CampaignsPageContent.
    //
    // Reached by CLICKING the tab rather than deep-linking `?tab=campaigns`:
    // that proves the tab strip actually switches panels, and it sidesteps a
    // flake where `networkidle` intermittently never settles on a cold
    // deep-link into the recharts-carrying campaigns bundle.
    slug: "auto-poster-campaigns-tab",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("tab", { name: "UGC Deals" }).click();
      await page.waitForTimeout(1500);
    },
  },
  {
    // D12 — the date cell's calendar, opened BY HOVER (the owner's request).
    // Driving the real pointer is the point: a fixture cannot prove that
    // hovering opens anything.
    slug: "auto-poster-date-hover-calendar",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    action: async (page) => {
      // Scoped INSIDE the date cell on purpose: the row itself carries
      // dnd-kit's `role="button"` (its `attributes` override `role="row"`), so
      // an unscoped role query resolves to the whole 1,336px row and "hover"
      // lands on empty space — which is exactly how the first capture of this
      // surface produced a screenshot with no calendar in it.
      await page
        .getByTestId("planner-date-cell")
        .first()
        .getByRole("button")
        .hover();
      await page.waitForTimeout(700);
    },
  },
  {
    // D12 — …and opened from the KEYBOARD, which is the half that a
    // hover-only implementation silently loses. Focus must land inside the
    // popover, so this screenshot is also the focus-ring evidence.
    slug: "auto-poster-date-keyboard-calendar",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    action: async (page) => {
      const trigger = page
        .getByTestId("planner-date-cell")
        .first()
        .getByRole("button");
      await trigger.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(700);
    },
  },
  {
    // Placement fix regression evidence (owner report, 2026-08-13): the
    // calendar used to open ON TOP of the date/time text instead of below
    // it. This is the LAST row (`.last()`), scrolled near the bottom of the
    // 900px viewport — the case where flipping ABOVE the trigger is correct
    // behaviour. Proves the fix didn't just force "always below" and push
    // the panel off-screen; `computePopoverPlacement` (lib/popover-placement.ts)
    // must still land it above without covering the trigger.
    slug: "auto-poster-date-hover-calendar-bottom",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    viewports: ["desktop"],
    action: async (page) => {
      // Published rows render the date as plain text (not reschedulable), so
      // `.last()` on the cell wrapper can land on a cell with no button at
      // all. Query the actual triggers directly — the last one is the last
      // SCHEDULED row's date/time control.
      //
      // Locator.hover() does its own "scroll into view" first, which brings
      // the element fully into view rather than flush against the bottom
      // edge — the opposite of what this surface needs to prove. Scroll it
      // to the viewport's bottom edge explicitly, then move the mouse to its
      // resulting on-screen position directly, so the trigger really does
      // sit where `window.innerHeight` has almost no room below it.
      const trigger = page.locator('[data-testid="planner-date-cell"] button').last();
      await trigger.evaluate((el) => el.scrollIntoView({ block: "end" }));
      const box = await trigger.boundingBox();
      if (!box) throw new Error("date trigger not found for bottom-of-viewport capture");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(700);
    },
  },

  {
    slug: "creator-identity-cards",
    path: "/review/harness/creator-identity-cards",
  },
  {
    slug: "creators-roster-card",
    path: "/review/harness/creators-roster-card",
  },
  {
    // Drives the REAL disclosure button so the click actually expands the
    // account list (not a separately fed "already expanded" fixture) —
    // proves the dropdown works, not just that it renders collapsed.
    slug: "creators-roster-card-accounts-expanded",
    path: "/review/harness/creators-roster-card",
    action: async (page) => {
      await page
        .getByRole("button", { name: /show connected accounts for alicia rivera/i })
        .click();
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "campaign-account-status",
    path: "/review/harness/campaign-account-status",
  },
  // ═══ Deal page: Facebook Page picker (2026-10-22) ═══
  // One Page per deal, picked from every Page the creator has. The dropdown is
  // opened by clicking the real trigger.
  { slug: "facebook-page-picker", path: "/review/harness/facebook-page-picker?state=selected" },
  {
    slug: "facebook-page-picker-open",
    path: "/review/harness/facebook-page-picker?state=selected",
    action: async (page) => {
      await page.getByTestId("facebook-page-picker").click();
      await page.getByRole("listbox").waitFor();
      await page.waitForTimeout(250);
    },
  },
  { slug: "facebook-page-picker-prompt", path: "/review/harness/facebook-page-picker?state=prompt" },
  {
    slug: "facebook-page-picker-prompt-open",
    path: "/review/harness/facebook-page-picker?state=prompt",
    action: async (page) => {
      await page.getByTestId("facebook-page-picker").click();
      await page.getByRole("listbox").waitFor();
      await page.waitForTimeout(250);
    },
  },
  { slug: "facebook-page-picker-blocked", path: "/review/harness/facebook-page-picker?state=blocked" },
  { slug: "facebook-page-picker-single", path: "/review/harness/facebook-page-picker?state=single" },
  // ═══ Deal page: ONE deal settings card under the accounts (2026-10-21) ═══
  // Revenue Tracking + Default Hashtags & @mentions + Posting Target, framed
  // by stand-ins for the platform grid above and the deal performance card below
  // (nothing follows the activity chart any more). The editors are opened by
  // clicking the real Edit controls, not by a fixture flag.
  {
    // The stat tiles stand in above, Earnings on its default "This month",
    // so the tile and the breakdown are seen side by side.
    slug: "deal-settings-card",
    path: "/review/harness/deal-revenue-gap?page=1&earnings=some",
    settleMs: 600,
    action: (page) => stubDealOutlook(page),
  },
  {
    slug: "deal-settings-card-edit-hashtags",
    path: "/review/harness/deal-revenue-gap?page=1&earnings=some",
    settleMs: 600,
    action: async (page) => {
      await page.getByTestId("hashtags-section").getByRole("button", { name: "Edit" }).click();
      await page.getByPlaceholder("#brand #marketing #ugc @yourbrand").waitFor();
      await page.getByTestId("deal-settings-card").scrollIntoViewIfNeeded();
    },
  },
  {
    slug: "deal-settings-card-edit-target",
    path: "/review/harness/deal-revenue-gap?page=1&earnings=some",
    settleMs: 600,
    action: async (page) => {
      await page.getByTestId("budget-target-card").getByRole("button", { name: "Edit" }).click();
      await page.getByLabel("Posting target").waitFor();
    },
  },
  {
    slug: "deal-settings-card-edit-revenue",
    path: "/review/harness/deal-revenue-gap?page=1&earnings=some",
    settleMs: 600,
    action: async (page) => {
      await page.getByTestId("revenue-tracking-card").getByRole("button", { name: "Edit" }).first().click();
      await page.waitForTimeout(300);
    },
  },
  {
    slug: "deal-settings-card-brand",
    path: "/review/harness/deal-revenue-gap?page=1&brand=1&earnings=some&hashtags=empty",
    settleMs: 600,
  },
  // ═══ Deal page: ONE "UGC Deal performance" card (2026-10-22) ═══
  // The engagement card and Post Activity merged: the tiles pick the metric,
  // one range + platform control drives all of them. Real controls clicked.
  { slug: "deal-performance", path: "/review/harness/deal-performance", settleMs: 400 },
  {
    slug: "deal-performance-views",
    path: "/review/harness/deal-performance",
    settleMs: 400,
    action: async (page) => {
      await page.getByTestId("metric-tile-views").click();
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "deal-performance-tiktok",
    path: "/review/harness/deal-performance",
    settleMs: 400,
    action: async (page) => {
      await page.getByRole("group", { name: "Performance platform" }).getByRole("button", { name: "TikTok" }).click();
      await page.getByTestId("metric-tile-views").click();
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "deal-performance-tiktok-unlinked",
    path: "/review/harness/deal-performance?case=tiktok-unlinked",
    settleMs: 400,
    action: async (page) => {
      await page.getByRole("group", { name: "Performance platform" }).getByRole("button", { name: "TikTok" }).click();
      await page.getByTestId("metric-tile-views").click();
      await page.waitForTimeout(150);
    },
  },
  { slug: "deal-performance-no-accounts", path: "/review/harness/deal-performance?case=no-accounts", settleMs: 400 },
  {
    slug: "deal-performance-no-accounts-views",
    path: "/review/harness/deal-performance?case=no-accounts",
    settleMs: 400,
    action: async (page) => {
      await page.getByTestId("metric-tile-views").click();
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "deal-performance-error",
    path: "/review/harness/deal-performance?case=error",
    settleMs: 400,
    action: async (page) => {
      await page.getByTestId("metric-tile-views").click();
      await page.waitForTimeout(150);
    },
  },
  { slug: "deal-performance-loading", path: "/review/harness/deal-performance?case=loading", settleMs: 400 },
  { slug: "deal-performance-posts-error", path: "/review/harness/deal-performance?case=posts-error", settleMs: 400 },
  { slug: "popular-creator-panel", path: "/review/harness/popular-creator-panel" },
  { slug: "popular-creator-card", path: "/review/harness/popular-creator-card" },
  { slug: "pay-flat-rate", path: "/review/harness/pay-flat-rate" },
  {
    slug: "inspiration-picker-tabs",
    path: "/review/harness/inspiration-picker-tabs",
    settleMs: 500,
  },
  {
    slug: "inspiration-picker-tabs-no-campaign",
    path: "/review/harness/inspiration-picker-tabs-no-campaign",
    settleMs: 500,
  },
  {
    // The player probes on mount and settles into its shell a tick later;
    // `networkidle` cannot see that because the probe fetch is stubbed
    // client-side and never hits the network.
    slug: "inline-video-player",
    path: "/review/harness/inline-video-player",
    settleMs: 500,
  },
  {
    slug: "account-reconnect-banner",
    path: "/review/harness/account-reconnect-banner",
  },
  // ── Outstand retired (2026-08-20) ────────────────────────────────────────
  // Both halves of the proof. `settleMs` covers the banner's own
  // /api/accounts fetch → setState → first paint; `networkidle` cannot see it
  // because the fetch is stubbed client-side and never hits the network.
  // The ABSENT surface matters as much as the PRESENT one: retiring a
  // provider must not start showing a notice to creators who never used it.
  {
    slug: "outstand-reconnect-banner",
    path: "/review/harness/outstand-reconnect-banner",
    settleMs: 500,
  },
  // YouTube onto Ripple's own daily upload limit: the real banner, its own
  // /api/accounts fetch stubbed, so `settleMs` covers fetch → paint.
  {
    slug: "youtube-direct-reconnect",
    path: "/review/harness/youtube-direct-reconnect",
    settleMs: 500,
  },
  {
    slug: "outstand-reconnect-banner-absent",
    path: "/review/harness/outstand-reconnect-banner-absent",
    settleMs: 500,
  },
  {
    slug: "outstand-accounts-card",
    path: "/review/harness/outstand-accounts-card",
    settleMs: 800,
  },
  // "Trending Now" after the popular-creators-only ruling. `settleMs` covers
  // the section's own fetch → setState → first paint.
  { slug: "trending-now", path: "/review/harness/trending-now", settleMs: 500 },
  {
    slug: "trending-now-thin",
    path: "/review/harness/trending-now-thin",
    settleMs: 500,
  },
  {
    slug: "trending-now-empty",
    path: "/review/harness/trending-now-empty",
    settleMs: 500,
  },
  // ── The inline loader (E2, 2026-07-30) ───────────────────────────────────
  // Two registrations of ONE route. `reduced` is the state that was broken:
  // with `prefers-reduced-motion: reduce` AND `hideLabel` the loader rendered
  // an empty span, so every migrated Spinner and every loading Button was
  // invisible to reduce-motion users. `settleMs` covers the post-mount media
  // query resolving — screenshotting at first paint would capture the
  // pre-hydration state and prove nothing.
  {
    slug: "loading-indicators",
    path: "/review/harness/loading-indicators",
    settleMs: 400,
  },
  {
    slug: "loading-indicators-reduced",
    path: "/review/harness/loading-indicators",
    reducedMotion: true,
    settleMs: 400,
  },
  { slug: "lesson-finish-footer", path: "/review/harness/lesson-finish-footer" },
  {
    // PROVES the disabled Finish button's tooltip actually renders on hover —
    // asserting it exists in the DOM (opacity-0 by default) is not evidence;
    // this drives a real hover on the real button and screenshots the result.
    // Desktop only: there is no hover on a touch viewport, which is exactly
    // why LessonFinishStatus carries the same reason as always-visible text.
    slug: "lesson-finish-footer-hover",
    path: "/review/harness/lesson-finish-footer",
    viewports: ["desktop"],
    action: async (page) => {
      await page
        .getByTestId("lesson-finish-locked")
        .getByRole("button", { name: /finish/i })
        .hover();
      await page.waitForTimeout(200);
    },
  },

  // ── The anonymous review page (app/review/[token]/page.tsx) ──────────────
  // The page loads from a stubbed fetch on mount; `networkidle` cannot see a
  // client-side stub, hence the settle.
  {
    slug: "review-pending",
    path: "/review/harness/public-review?state=pending",
    settleMs: 400,
  },
  {
    // 2026-07-30 — feedback decoupled from the decision. The pending screen now
    // shows ONE optional note box above Approve / Deny instead of a third
    // "Deny with feedback" button that swapped the panel for a textarea.
    slug: "review-approved-with-feedback",
    path: "/review/harness/public-review?state=approved-with-feedback",
    settleMs: 400,
  },
  // ─── The review OUTCOME loop on the Auto Poster slide-out ─────────────────
  // Owner 2026-07-30: "when the reviewer denies, where does it show up on the
  // post planner slide out?" — for a TARGET-LESS row the honest answer was
  // "nowhere" (that row takes the COMPOSE branch, where the denial banner never
  // rendered). Both branches are captured.
  // The post DETAIL page — the screen in the owner's screenshot.
  {
    slug: "post-detail-denied",
    path: "/review/harness/post-review-outcome/harness-post-review-outcome?state=denied",
    settleMs: 500,
  },
  {
    slug: "post-detail-accepted",
    path: "/review/harness/post-review-outcome/harness-post-review-outcome?state=accepted",
    settleMs: 500,
  },
  {
    slug: "post-detail-no-decision",
    path: "/review/harness/post-review-outcome/harness-post-review-outcome?state=no-decision",
    settleMs: 500,
  },
  {
    slug: "planner-denied",
    path: "/review/harness/review-outcome?state=denied",
    settleMs: 500,
  },
  {
    slug: "planner-denied-draft",
    path: "/review/harness/review-outcome?state=denied-draft",
    settleMs: 500,
  },
  {
    slug: "planner-denied-no-note",
    path: "/review/harness/review-outcome?state=denied-no-note",
    settleMs: 500,
  },
  {
    slug: "planner-accepted",
    path: "/review/harness/review-outcome?state=accepted",
    settleMs: 500,
  },
  {
    slug: "planner-accepted-no-note",
    path: "/review/harness/review-outcome?state=accepted-no-note",
    settleMs: 500,
  },
  {
    // The #1173 case and the majority of rows: SCHEDULED, no decision on file.
    // The panel must render NOTHING here.
    slug: "planner-no-decision",
    path: "/review/harness/review-outcome?state=no-decision",
    settleMs: 500,
  },
  {
    slug: "review-already-published",
    path: "/review/harness/public-review?state=already-published",
    settleMs: 400,
  },
  {
    // FIX 1 (2026-07-29): the owner-reported bug — a SCHEDULED post on a
    // campaign that never required approval must NOT read as "Approved".
    slug: "review-scheduled-no-approval",
    path: "/review/harness/public-review?state=scheduled-no-approval",
    settleMs: 400,
  },
  {
    // FIX 1b (2026-07-30): the SAME post status as the surface above, but past
    // due with no publishJobId. The card above claims "on its way as
    // scheduled", which was measured false for 4 of 64 live links (incl. the
    // owner's). Captured next to it so the two cards can be compared directly.
    slug: "review-no-approval-stalled",
    path: "/review/harness/public-review?state=no-approval-stalled",
    settleMs: 400,
  },
  {
    slug: "review-approved",
    path: "/review/harness/public-review?state=approved",
    settleMs: 400,
  },
  {
    slug: "review-changes-requested",
    path: "/review/harness/public-review?state=changes-requested",
    settleMs: 400,
  },
  {
    slug: "review-revoked",
    path: "/review/harness/public-review?state=revoked",
    settleMs: 400,
  },
  {
    slug: "review-expired",
    path: "/review/harness/public-review?state=expired",
    settleMs: 400,
  },
  {
    // POST-DECISION, driven through the REAL Deny button rather than fed as a
    // fixture — this proves the button wires to the deny action and that the
    // page re-renders into the denied screen.
    slug: "review-after-deny",
    path: "/review/harness/public-review?state=pending",
    settleMs: 400,
    action: async (page) => {
      await page.getByRole("button", { name: "Deny", exact: true }).click();
      await page.waitForTimeout(400);
    },
  },

  // ── The creator-side share affordance (components/posts/ReviewLinkShare) ──
  { slug: "review-link-share", path: "/review/harness/review-link-share" },
  {
    // HOVER-REVEALED COPY BUTTON. Desktop only: below 640px (and on any coarse
    // pointer) the button is permanently visible by design, so there is no
    // hover state to capture there — `review-link-share--mobile-*` above is
    // the evidence for that case.
    slug: "review-link-share-hover",
    path: "/review/harness/review-link-share",
    viewports: ["desktop"],
    action: async (page) => {
      await page.getByTestId("review-link-field").first().hover();
      await page.waitForTimeout(250);
    },
  },
  {
    // THE "COPIED" CONFIRMATION, driven by a real click on the real button.
    slug: "review-link-share-copied",
    path: "/review/harness/review-link-share",
    viewports: ["desktop"],
    action: async (page) => {
      const field = page.getByTestId("review-link-field").first();
      await field.hover();
      await field.getByTestId("review-link-copy").click();
      await page.waitForTimeout(250);
    },
  },

  // ── The review link on the planner's Ripple rows (owner ruling 2026-07-26) ─
  // The real PostPlannerTable behind a stubbed fetch. It renders from a mount
  // effect and animates its phase sections in, so it needs a settle.
  {
    slug: "planner-review-link",
    path: "/review/harness/planner-review-link",
    settleMs: 700,
  },
  // Planner phase pills — the six-state style map, on both bases, both themes.
  // Real import of PHASE_PILL_STYLES, so it cannot drift from what ships.
  {
    slug: "phase-pills",
    path: "/review/harness/phase-pills",
  },
  // Campaign-name tag on planner rows (owner ruling 2026-08-12). Real
  // PostPlannerTable, default flat view — three campaigns + one campaign-less
  // row, one with a long name to check truncation at 390px.
  {
    slug: "planner-campaign-tag",
    path: "/review/harness/planner-campaign-tag",
    settleMs: 700,
  },
  // ═══ The boosted change freeze, on the row's delete control ═══════════════
  // Owner: *"I shouldn't be able to delete a row from Postponer if the post is
  // boosted and already scheduled within three hours"*. The X is hover-revealed,
  // so the capture HOVERS the frozen row for real rather than forcing a class:
  // what is being judged is that a creator who reaches for it finds it dead and
  // reads why, not that a disabled attribute exists in the DOM.
  //
  // Desktop only for the hovered state (there is no hover on a touch viewport);
  // the resting capture below runs at both widths so the 390px row is judged too.
  {
    slug: "planner-boosted-delete-lock-hovered",
    path: "/review/harness/planner-boosted-delete-lock",
    settleMs: 700,
    viewports: ["desktop"],
    action: async (page) => {
      const locked = page
        .locator('[data-testid="planner-row"]')
        .filter({ hasText: "goes live in 40 minutes" })
        .first();
      await locked.hover();
      await page.waitForTimeout(200);
    },
  },
  {
    slug: "planner-boosted-delete-lock",
    path: "/review/harness/planner-boosted-delete-lock",
    settleMs: 700,
  },
  // ═══ UGC deal groups: reorder + collapse (owner, 2026-10-17) ═══════════════
  // *"I need to be able to move around the different ugc deals and reorder
  // them and collapse and extend it"*. Six deals over two phases, Personal
  // Brand collapsed. The drag and the keyboard move are DRIVEN, not faked.
  {
    slug: "planner-deal-groups",
    path: "/review/harness/planner-deal-groups",
    settleMs: 700,
  },
  {
    slug: "planner-deal-groups-hovered",
    path: "/review/harness/planner-deal-groups",
    settleMs: 700,
    viewports: ["desktop"],
    action: async (page) => {
      await page.locator('[data-deal-key="c-invo"] > div.group').first().hover();
      await page.waitForTimeout(250);
    },
  },
  {
    // A REAL pointer drag: Higgsfield picked up and carried over Orthagonal.
    // The mid-drag frame is a VIEWPORT shot taken inside the action
    // (`planner-deal-groups-dragging-held--<viewport>--<theme>.png`): the
    // runner's fullPage screenshot resizes the page, and dnd-kit cancels a
    // drag on resize. The runner's own capture is then the board AFTER the
    // drop, so both halves of the gesture are evidence.
    slug: "planner-deal-groups-dropped",
    path: "/review/harness/planner-deal-groups",
    settleMs: 700,
    action: async (page) => {
      const from = await page.locator('[data-deal-key="c-higgsfield"] > div.group').first().boundingBox();
      const to = await page.locator('[data-deal-key="c-orthagonal"]').first().boundingBox();
      if (!from || !to) throw new Error("deal headers not found");
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 12, { steps: 3 });
      await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 8 });
      await page.waitForTimeout(250);
      if ((await page.getByTestId("deal-drop-line").count()) !== 1) {
        throw new Error("deal drag did not start: no drop line on the target");
      }
      const vp = (page.viewportSize()?.width ?? 0) < 768 ? "mobile" : "desktop";
      const theme = (await page.evaluate(() => document.documentElement.classList.contains("dark")))
        ? "dark"
        : "light";
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `planner-deal-groups-dragging-held--${vp}--${theme}.png`),
      });
      await page.mouse.up();
      await page.waitForTimeout(300);
    },
  },
  {
    // The VA / editor planner: same reorder + collapse, Personal Brand
    // collapsed, grip revealed by hovering Invo.
    slug: "planner-viewer-deal-groups",
    path: "/review/harness/planner-viewer-deal-groups",
    settleMs: 700,
    action: async (page) => {
      await page.getByTestId("viewer-deal-group").nth(1).locator(":scope > div.group").hover();
      await page.waitForTimeout(250);
    },
  },
  {
    // Keyboard path: focus Higgsfield's grip, ArrowDown twice.
    slug: "planner-deal-groups-keyboard",
    path: "/review/harness/planner-deal-groups",
    settleMs: 700,
    viewports: ["desktop"],
    action: async (page) => {
      await page.locator('[data-deal-key="c-higgsfield"] [data-testid="deal-group-grip"]').first().focus();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(250);
    },
  },
  // Owner, 2026-10-23: "there should be add new vid button for every
  // category there isnt one for teamily". Teamily (12 rows, over the cap)
  // above Zeta in Not started, Invo collapsed, empty phases below. Each
  // expanded deal group ends with its own add bar.
  {
    slug: "planner-add-per-deal",
    path: "/review/harness/planner-deal-groups?state=add-per-deal",
    settleMs: 700,
  },
  {
    slug: "planner-add-per-deal-show-all",
    path: "/review/harness/planner-deal-groups?state=add-per-deal",
    settleMs: 700,
    action: async (page) => {
      // The theme context is shared across viewports and Show all persists in
      // its localStorage, so the second viewport may already be expanded.
      const showLess = page.getByRole("button", { name: "Show less" });
      const showAll = page.getByRole("button", { name: "Show all (12)" });
      await showLess.or(showAll).first().waitFor();
      if (await showAll.isVisible()) await showAll.click();
      await showLess.waitFor();
      await page.waitForTimeout(300);
    },
  },
  {
    slug: "planner-add-per-deal-flat",
    path: "/review/harness/planner-deal-groups?state=add-per-deal&mode=flat",
    settleMs: 700,
  },
  // Campaign picker dropdown (owner: "what happened to this being a
  // dropdown"), backported from V2's shadcn Select. Real PlannerSlideout,
  // `needsCampaignPicker` path (no campaign pre-assigned), four campaigns
  // incl. one long name for truncation. CLOSED proves it reads as a single
  // trigger, not a stacked button list; OPEN (driven by a real click) proves
  // the menu sits below the trigger without covering it.
  {
    slug: "planner-campaign-dropdown-closed",
    path: "/review/harness/planner-campaign-dropdown",
    settleMs: 700,
  },
  {
    slug: "planner-campaign-dropdown-open",
    path: "/review/harness/planner-campaign-dropdown",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("combobox").click();
      await page.waitForTimeout(300);
    },
  },
  // An ALREADY-ASSIGNED campaign is now the SAME live dropdown, not a dead
  // static tag (owner: "if it's set to a campaign I should be able to click
  // on it to change it"). CLOSED proves it's pre-selected to the current
  // campaign; OPEN (driven by a real click) proves the menu opens populated
  // with the other postable campaigns over it, not blank (the #1297 bug).
  {
    slug: "planner-campaign-reassign-closed",
    path: "/review/harness/planner-campaign-reassign",
    settleMs: 700,
  },
  {
    slug: "planner-campaign-reassign-open",
    path: "/review/harness/planner-campaign-reassign",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("combobox").click();
      await page.waitForTimeout(300);
    },
  },
  // Deliberately non-interactive case: only one postable campaign exists, so
  // there is nothing to switch to. Falls back to the static tag — but with a
  // visible reason, not a silently-dead chip.
  {
    slug: "planner-campaign-reassign-locked",
    path: "/review/harness/planner-campaign-reassign?case=locked",
    settleMs: 700,
  },
  // ═══ Boosted posts under the approval model (spec 2.7, B8, B13) ═══════════
  // A HELD Boosted post is already scheduled with Swello; approval only opens
  // the posting gate. `board` = the planner rows (held with Swello's times, held
  // about to lapse, held but not at Swello yet, at Swello, refused, an ordinary
  // post). The slideout states are the same posts opened: the "Waiting for
  // approval · approve by <ET>" chip, Approve with no cost, the per-platform
  // times, and a FAILED post with no per-target Retry. The `-resave` captures
  // DRIVE the real Change Time -> Update, so the toast on screen is the one a
  // held, blocked or refused save really produces.
  {
    slug: "planner-held-boosted-board",
    path: "/review/harness/planner-held-boosted?state=board",
    settleMs: 900,
  },
  // The at-Swello row keeps its change-time control beside the chips; the
  // locked row has none; the published row (under "Posted") shows its links.
  {
    slug: "planner-held-boosted-board-posted",
    path: "/review/harness/planner-held-boosted?state=board",
    settleMs: 900,
    action: async (page: Page) => {
      await page.getByRole("button", { name: /^Posted\b/i }).click();
      await page.getByText("Published at Swello").scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
    },
  },
  {
    slug: "planner-held-boosted-board-picker",
    path: "/review/harness/planner-held-boosted?state=board",
    settleMs: 900,
    action: async (page: Page) => {
      await page.getByTestId("planner-row").filter({ hasText: "At Swello: approved" }).getByTestId("planner-requested-time-cell").getByRole("button", { name: /Change date and time/ }).click();
      await page.waitForTimeout(400);
    },
  },
  // A FAILED row that a new time RE-HOLDS (creator approval on): the row's
  // calendar refuses "In 3 hours" with the HELD floor's sentence (4h10m), the
  // same rule PATCH answers 400 BOOSTED_HELD_MIN_LEAD_TIME with (#1802 gap).
  {
    slug: "planner-held-boosted-board-rehold-picker",
    path: "/review/harness/planner-held-boosted?state=board",
    settleMs: 900,
    action: async (page: Page) => {
      await page.getByTestId("planner-row").filter({ hasText: "a new time holds it again" }).getByRole("button", { name: /Change date and time/ }).click();
      await page.getByRole("button", { name: "In 3 hours" }).click();
      await page.getByTestId("datetime-lead-error").waitFor();
      await page.waitForTimeout(300);
    },
  },
  ...(["held", "too-late", "closing", "at-swello", "refused"] as const).map((state) => ({
    slug: `planner-held-boosted-${state}`,
    path: `/review/harness/planner-held-boosted?state=${state}`,
    settleMs: 1200,
  })),
  ...(["held", "at-swello", "refused"] as const).map((state) => ({
    slug: `planner-held-boosted-${state}-accounts`,
    path: `/review/harness/planner-held-boosted?state=${state}`,
    settleMs: 1200,
    action: async (page: Page) => {
      await page.locator("label", { hasText: /^Accounts$/ }).first().evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(300);
    },
  })),
  ...(["held-resave", "blocked-resave", "refused-resave"] as const).map((state) => ({
    slug: `planner-held-boosted-${state}`,
    path: `/review/harness/planner-held-boosted?state=${state}`,
    settleMs: 1200,
    action: async (page: Page) => {
      await page.getByRole("button", { name: "Change Time" }).click();
      await page.getByRole("button", { name: "Update" }).click();
      await page.waitForTimeout(500);
    },
  })),
  // The batch POST results (B8 on the batch path): every row of a Boosted batch
  // says what the posting partner did with it, and the summary never says
  // "All N scheduled" while one is held, refused or not sent. The panel is
  // DRIVEN (files staged, deal picked, Schedule pressed) against a stub.
  ...([["results", false], ["boostedResults", false], ["boostedResults", true]] as const).map(([world, end]) => ({
    slug: `batch-post-${world}${end ? "-end" : ""}`,
    path: `/review/harness/batch-post?world=${world}`,
    settleMs: 2500,
    action: async (page: Page) => {
      await page.getByTestId("batch-summary").filter({ hasNotText: / of \d+ done\./ }).waitFor({ timeout: 15_000 });
      // `-end`: the list scrolls inside its own box; show the last rows too.
      if (end) await page.locator('[data-testid^="batch-row-"]').last().scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
    },
  })),
  // Planner phase pills — the six-state style map, on both bases, both themes.
  // Real import of PHASE_PILL_STYLES, so it cannot drift from what ships.
  // ═══ System Health tab badge — the four states an operator must tell apart ═══
  // A REAL import of AdminNav. The badge previously had two states (red for an
  // open CRITICAL/ERROR, muted for everything else), so a WARN was invisible —
  // an 18-day stale yt-dlp pin and 422 dead-Instagram occurrences both reached
  // nobody. The amber middle rung has to be distinguishable from BOTH the muted
  // and the red one, in light and dark.
  {
    slug: "admin-nav-badge",
    path: "/review/harness/admin-nav-badge",
  },
  {
    slug: "phase-pills",
    path: "/review/harness/phase-pills",
  },
  // Posting maintenance mode, client half. Paused vs live, side by side: the
  // gated publish control must read as unavailable and stay READABLE, and the
  // planning controls beside it must look untouched.
  {
    slug: "posting-paused-gate",
    path: "/review/harness/posting-paused-gate",
  },
  // Task #129 — targetless-row planner display (real PostPlannerTable).
  {
    slug: "planner-targetless-status",
    path: "/review/harness/planner-targetless-status",
    settleMs: 700,
  },
  // Task #129 — targetless-row PostCard display (campaign page / dashboard).
  {
    slug: "post-card-targetless-status",
    path: "/review/harness/post-card-targetless-status",
  },
  // Task #129 — targetless-row post-detail page display.
  {
    slug: "post-detail-targetless-status",
    path: `/review/harness/post-detail-targetless-status/harness-post-129`,
  },
  // Task #129 — targetless-row PostCalendar display (month view's "selected
  // day" panel — the one surface in this component that renders the raw
  // status badge). Opens the panel by clicking today's day-number cell.
  {
    slug: "post-calendar-targetless-status",
    path: "/review/harness/post-calendar-targetless-status",
    action: async (page) => {
      const today = new Date().getDate();
      // Click the day-NUMBER span itself, not the day cell's full bounding
      // box — the cell is large enough that its box center can land on top
      // of one of the stacked post mini-blocks inside it, which stops
      // propagation and navigates to /posts/[id] instead of opening the
      // panel. The number span sits alone above the post blocks, so a click
      // there can only bubble to the cell's own onClick.
      const daySpan = page
        .locator("span", { hasText: new RegExp(`^${today}$`) })
        .first();
      await daySpan.click();
      await page.waitForTimeout(300);
    },
  },
  {
    // THE HOVER-REVEALED COPY BUTTON, ON A REAL ROW. Desktop only: below 640px
    // (and on any coarse pointer) it is permanently visible by design, which is
    // what `planner-review-link--mobile-*` above is the evidence for.
    //
    // The row is hovered, NOT the affordance — the reveal is bound to the row's
    // `group`, and hovering the chip itself would prove the wrong thing.
    slug: "planner-review-link-hover",
    path: "/review/harness/planner-review-link",
    viewports: ["desktop"],
    settleMs: 700,
    action: async (page) => {
      await page.getByTestId("planner-row").first().hover();
      await page.waitForTimeout(250);
    },
  },
  {
    // The "Copied" confirmation, driven by a real click on the real button.
    slug: "planner-review-link-copied",
    path: "/review/harness/planner-review-link",
    viewports: ["desktop"],
    settleMs: 700,
    action: async (page) => {
      const row = page.getByTestId("planner-row").first();
      await row.hover();
      await row.getByTestId("review-link-copy").click();
      await page.waitForTimeout(250);
    },
  },
  {
    // THE REPAIR, DRIVEN END TO END: copying a row whose 7 days lapsed mints a
    // fresh link and copies that. The row's dim, un-clickable label must have
    // turned into the live blue anchor by the time this lands — otherwise the
    // feature is still the 7-day pulse this state exists to disprove.
    slug: "planner-review-link-expired-copied",
    path: "/review/harness/planner-review-link",
    viewports: ["desktop"],
    settleMs: 700,
    action: async (page) => {
      const row = page
        .getByTestId("planner-row")
        .filter({ hasText: "Gym bag essentials" })
        .first();
      await row.hover();
      await row.getByTestId("review-link-copy").click();
      await page.waitForTimeout(400);
    },
  },

  // Admin creator-curation (owner ruling 2026-07-26). These render the REAL
  // AdminInspirationTab with a stubbed `fetch`, and the harness clicks into a
  // sub-view from an effect after mount — so `networkidle` is not enough on
  // its own and every one of them needs a settle.
  {
    slug: "admin-curation-popular",
    path: "/review/harness/admin-curation-popular",
    settleMs: 800,
  },
  {
    slug: "admin-curation-all-creators",
    path: "/review/harness/admin-curation-all-creators",
    settleMs: 800,
  },
  {
    slug: "admin-curation-review",
    path: "/review/harness/admin-curation-review",
    settleMs: 800,
  },
  {
    slug: "admin-curation-review-empty",
    path: "/review/harness/admin-curation-review-empty",
    settleMs: 800,
  },
  {
    // AlertGroupCard fetches its member rows only when a group is expanded,
    // through a client-side stub that never hits the network — so
    // `networkidle` resolves before the expanded body has rendered.
    slug: "alert-groups",
    path: "/review/harness/alert-groups",
    settleMs: 500,
  },

  // Segment-level error boundaries (hardening #57): /finances,
  // /campaigns/[id], /posts/create, /brand/payments.
  {
    slug: "error-boundaries-normal",
    path: "/review/harness/error-boundaries?variant=normal",
  },
  {
    slug: "error-boundaries-chunk",
    path: "/review/harness/error-boundaries?variant=chunk",
  },

  // ── AddToPlannerSlideout — script moved into the insights column ─────────
  // The real component behind SlideoutPanel (a framer-motion spring
  // transition on open), so each case needs a settle beat before capture.
  {
    slug: "add-to-planner-slideout-stored-script",
    path: "/review/harness/add-to-planner-slideout?case=stored-script",
    settleMs: 500,
  },
  {
    slug: "add-to-planner-slideout-no-script",
    path: "/review/harness/add-to-planner-slideout?case=no-script",
    settleMs: 500,
  },
  {
    slug: "add-to-planner-slideout-long-script",
    path: "/review/harness/add-to-planner-slideout?case=long-script",
    settleMs: 500,
  },
  // SCROLLED variants: the panel's content lives in its own internal
  // `overflow-y-auto` div inside a `position: fixed` panel, so the outer
  // document never grows and a plain `fullPage` screenshot only ever shows
  // what's visible at scroll-top 0 — never enough, at any viewport, to see
  // POST DETAILS transition into SCRIPT (the entire point of this harness).
  // These scroll the real SCRIPT section into view (centered, so some of
  // POST DETAILS stays visible above it) before capturing.
  {
    slug: "add-to-planner-slideout-stored-script-scrolled",
    path: "/review/harness/add-to-planner-slideout?case=stored-script",
    settleMs: 500,
    action: async (page) => {
      await page.evaluate(() => {
        document
          .querySelector('[data-testid="video-transcript-section"]')
          ?.scrollIntoView({ block: "center" });
      });
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "add-to-planner-slideout-no-script-scrolled",
    path: "/review/harness/add-to-planner-slideout?case=no-script",
    settleMs: 500,
    action: async (page) => {
      await page.evaluate(() => {
        document
          .querySelector('[data-testid="video-transcript-section"]')
          ?.scrollIntoView({ block: "center" });
      });
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "add-to-planner-slideout-long-script-scrolled",
    path: "/review/harness/add-to-planner-slideout?case=long-script",
    settleMs: 500,
    action: async (page) => {
      await page.evaluate(() => {
        document
          .querySelector('[data-testid="video-transcript-section"]')
          ?.scrollIntoView({ block: "center" });
      });
      await page.waitForTimeout(150);
    },
  },
  // ── Ask console contextual suggestion chips (feat/ask-contextual-suggestions) ──
  // AskPanel fetches GET /api/campaigns + GET /api/inspiration/niches on
  // mount (client-side stub, see AskPanelHarness.tsx) — `networkidle` can't
  // see that, hence the settle.
  {
    slug: "ask-panel-contextual",
    path: "/review/harness/ask-panel-contextual",
    settleMs: 500,
  },
  {
    slug: "ask-panel-general-fallback",
    path: "/review/harness/ask-panel-general-fallback",
    settleMs: 500,
  },
  // ── Ask proposes planner rows ─────────────────────────────────────────────
  // Eight states on one page — the add card's five plus the removal card's
  // three — nearly all of which only exist as a server RESPONSE (see
  // AskProposalHarness.tsx). The confirmed and partially-failed states are
  // produced by pressing the real buttons, never by hand-feeding a fixture.
  {
    slug: "ask-proposal-card",
    path: "/review/harness/ask-proposal",
    settleMs: 400,
    action: async (page) => {
      await page
        .locator('[data-testid="proposal-confirm-target"] button')
        .click();
      await page
        .locator("text=/Added 3 rows to your planner/i")
        .first()
        .waitFor({ timeout: 5000 });
      // The removal card's PARTIAL result, produced the same way: press the
      // real button against a door that answers 409 for one of the three rows.
      await page
        .locator('[data-testid="removal-confirm-target"] button')
        .click();
      await page
        .locator("text=/being published right now/i")
        .first()
        .waitFor({ timeout: 5000 });
    },
  },
  // ── Link-only Ask (owner report 2026-08-20) ───────────────────────────────
  // A pasted link plus "give me the transcript" now skips corpus retrieval.
  // Both halves of that change are COPY — the wait bubble and the Sources
  // strip — so they are captured beside the comparative ask, which must be
  // visibly unchanged.
  {
    slug: "ask-link-only",
    path: "/review/harness/ask-link-only",
  },

  // ── Org Resources library + picker (#1165/#1166) ─────────────────────────
  // Every one of these loads via a client-side stubbed `fetch` on mount, so
  // `networkidle` alone can't see the resulting render — each needs a settle.
  {
    slug: "org-resources-library-populated",
    path: "/review/harness/org-resources-library?case=populated",
    settleMs: 500,
  },
  {
    slug: "org-resources-library-empty",
    path: "/review/harness/org-resources-library?case=empty",
    settleMs: 500,
  },
  {
    slug: "org-resources-library-error",
    path: "/review/harness/org-resources-library?case=error",
    settleMs: 500,
  },
  {
    slug: "org-resource-picker",
    path: "/review/harness/org-resource-picker",
  },
  {
    slug: "member-org-resources-course",
    path: "/review/harness/member-org-resources?surface=course",
    settleMs: 500,
  },
  {
    slug: "member-org-resources-roadmap",
    path: "/review/harness/member-org-resources?surface=roadmap",
    settleMs: 500,
  },
  {
    slug: "leader-attach-resources-course",
    path: "/review/harness/leader-attach-resources?surface=course",
    settleMs: 500,
  },
  {
    slug: "leader-attach-resources-roadmap",
    path: "/review/harness/leader-attach-resources?surface=roadmap",
    settleMs: 500,
  },

  // ── Leader roadmap check-off (#leader-roadmap-checkoff, 2026-08-15) ──────
  // Owner: "on the team side I should be able to check off items on my end
  // for my creators aswell". The real CreatorMemberOpsCard (leader
  // creator-detail hub, Roadmap tab) and the real MemberRoadmapView (member's
  // own page), stubbed via e2e/visual/fixtures/leader-roadmap-checkoff.ts.
  {
    // The leader's Roadmap tab at rest: one plain actionable step (a working
    // "Mark done" button), one lesson-gated refused step, one required-field
    // refused step, one leader-completed step ("done ... by Coach Sam"), and
    // one member-self-completed step (plain "done ...", no attribution).
    slug: "leader-roadmap-checkoff-mixed",
    path: "/review/harness/leader-roadmap-checkoff?view=leader",
    settleMs: 500,
  },
  {
    // The headline proof: click the REAL "Mark done" button on the
    // actionable step and it becomes done — not a second hand-fed fixture.
    slug: "leader-roadmap-checkoff-after-mark-done",
    path: "/review/harness/leader-roadmap-checkoff?view=leader",
    settleMs: 500,
    action: async (page) => {
      await page.getByRole("button", { name: /mark done/i }).first().click();
      await page.waitForTimeout(400);
    },
  },
  {
    // The MEMBER's own view of the exact same roadmap, unchanged by this
    // feature — including the leader-completed step, which a member simply
    // sees as done (no "by" line; that's leader-only information).
    slug: "leader-roadmap-checkoff-member-view",
    path: "/review/harness/leader-roadmap-checkoff?view=member",
    settleMs: 500,
  },

  {
    slug: "sidebar-resources-nav-community-visible",
    path: "/review/harness/sidebar-resources-nav?org=community&hidden=0",
    settleMs: 500,
  },
  {
    slug: "sidebar-resources-nav-brand-visible",
    path: "/review/harness/sidebar-resources-nav?org=brand&hidden=0",
    settleMs: 500,
  },
  {
    slug: "sidebar-resources-nav-hidden",
    path: "/review/harness/sidebar-resources-nav?org=community&hidden=1",
    settleMs: 500,
  },

  // ── Referrals moved from the sidebar nav into the account dropdown ──────
  // (owner: "move the referrals item from the nav bar into this modal"). The
  // dropdown only exists once opened, so both captures drive the real
  // profile button rather than screenshotting the closed menu — a closed
  // shot proves nothing about where the item landed.
  {
    slug: "sidebar-referrals-menu-unlocked",
    path: "/review/harness/sidebar-referrals-menu?locked=0",
    settleMs: 300,
    action: async (page) => {
      await page.getByRole("button", { name: "User menu" }).click();
      await page.waitForTimeout(300);
    },
  },
  {
    slug: "sidebar-referrals-menu-locked",
    path: "/review/harness/sidebar-referrals-menu?locked=1",
    settleMs: 300,
    action: async (page) => {
      await page.getByRole("button", { name: "User menu" }).click();
      await page.waitForTimeout(300);
    },
  },

  // ── Grok PR #1156-#1160 review fixes ─────────────────────────────────────
  // Defect 1: BrandTopVideos silently blanked its grid on an unrelated
  // parent re-render (fresh `[]` literal misread as a new payload by the
  // identity-keyed seed-reconcile effect). Loaded state, then the SAME
  // "unrelated re-render" shape driven for real via the harness's button —
  // the grid must still show its videos afterward.
  {
    slug: "top-videos-defect1-loaded",
    path: "/review/harness/top-videos-defect1",
    settleMs: 400,
  },
  {
    slug: "top-videos-defect1-after-rerender",
    path: "/review/harness/top-videos-defect1",
    settleMs: 400,
    action: async (page) => {
      await page.getByTestId("simulate-rerender").click();
      await page.waitForTimeout(200);
    },
  },
  // Defect 2: "Remove uploaded video" only cleared local state, leaving the
  // video attached server-side and its public review link live. Attached
  // state (card + review link), then the REAL X button driven — both the
  // video card and the review-link section must be gone afterward.
  {
    // The slideout's content lives in its own internal `overflow-y-auto` div
    // inside a `position: fixed` panel (same shape as the
    // add-to-planner-slideout "-scrolled" variants above), so the outer
    // document never grows and a plain `fullPage` screenshot only shows
    // scroll-top 0 — never far enough down to see the video/review-link
    // section this harness exists to verify.
    slug: "planner-remove-video-attached",
    path: "/review/harness/planner-remove-video",
    settleMs: 500,
    action: async (page) => {
      await page
        .getByRole("button", { name: "Remove uploaded video" })
        .scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "planner-remove-video-removed",
    path: "/review/harness/planner-remove-video",
    settleMs: 500,
    action: async (page) => {
      const removeButton = page.getByRole("button", {
        name: "Remove uploaded video",
      });
      await removeButton.scrollIntoViewIfNeeded();
      await removeButton.click();
      await page.waitForTimeout(400);
    },
  },
  // Owner 2026-10-22: a Drive attach cleared the link and Schedule then asked
  // for a Drive link. Drive tab with a pasted link, the attached card after
  // the REAL "Attach from Drive" click, then the REAL Schedule click.
  {
    slug: "planner-drive-attach-before",
    path: "/review/harness/planner-drive-attach",
    settleMs: 500,
    action: async (page) => {
      await page.getByRole("button", { name: "Drive", exact: true }).click();
      const input = page.getByPlaceholder("https://drive.google.com/file/d/...");
      await input.fill("https://drive.google.com/file/d/1AbCdEf/view");
      await input.scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "planner-drive-attach-attached",
    path: "/review/harness/planner-drive-attach",
    settleMs: 500,
    action: async (page) => {
      await page.getByRole("button", { name: "Drive", exact: true }).click();
      await page
        .getByPlaceholder("https://drive.google.com/file/d/...")
        .fill("https://drive.google.com/file/d/1AbCdEf/view");
      await page.getByRole("button", { name: "Attach from Drive" }).click();
      const card = page.getByText("Attached from Drive, ready to schedule");
      await card.waitFor({ timeout: 10_000 });
      await card.scrollIntoViewIfNeeded();
      // Let the attach toast leave so it does not cover the panel header.
      await page.getByText("Video attached from Drive", { exact: true }).waitFor({ state: "detached", timeout: 15_000 });
    },
  },
  // Back on the Drive tab after the attach: the box is empty, and the line
  // under it says which video Schedule will use.
  {
    slug: "planner-drive-attach-drive-tab",
    path: "/review/harness/planner-drive-attach",
    settleMs: 500,
    action: async (page) => {
      await page.getByRole("button", { name: "Drive", exact: true }).click();
      await page
        .getByPlaceholder("https://drive.google.com/file/d/...")
        .fill("https://drive.google.com/file/d/1AbCdEf/view");
      await page.getByRole("button", { name: "Attach from Drive" }).click();
      await page.getByText("Attached from Drive, ready to schedule").waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "Drive", exact: true }).click();
      const note = page.getByText("gym-routine-final.mp4 is attached. Paste a link to replace it.");
      await note.waitFor({ timeout: 5_000 });
      await note.scrollIntoViewIfNeeded();
      // Let the attach toast leave so it does not cover the panel header.
      await page.getByText("Video attached from Drive", { exact: true }).waitFor({ state: "detached", timeout: 15_000 });
    },
  },
  {
    slug: "planner-drive-attach-scheduled",
    path: "/review/harness/planner-drive-attach",
    settleMs: 500,
    action: async (page) => {
      await page.getByRole("button", { name: "Drive", exact: true }).click();
      await page
        .getByPlaceholder("https://drive.google.com/file/d/...")
        .fill("https://drive.google.com/file/d/1AbCdEf/view");
      await page.getByRole("button", { name: "Attach from Drive" }).click();
      const card = page.getByText("Attached from Drive, ready to schedule");
      await card.waitFor({ timeout: 10_000 });
      await page.getByText("Video attached from Drive", { exact: true }).waitFor({ state: "detached", timeout: 15_000 });
      await page.getByRole("button", { name: /schedule post/i }).click();
      // The success toast (any of the five schedule messages) must mount,
      // never the "Please enter a Google Drive link." refusal.
      const toastText = page
        .getByText(/Locked in\.|Scheduled!|All set\.|Done! Your content|Posted to the calendar/)
        .first();
      await toastText.waitFor({ timeout: 10_000 });
      // It mounts at opacity 0 and springs in; shoot it once fully painted.
      await page.waitForFunction(
        () =>
          Array.from(document.querySelectorAll("[aria-live]")).some(
            (el) =>
              getComputedStyle(el).opacity === "1" &&
              /Locked in\.|Scheduled!|All set\.|Done! Your content|Posted to the calendar/.test(el.textContent ?? ""),
          ),
        undefined,
        { timeout: 5_000 },
      );
      await card.scrollIntoViewIfNeeded();
    },
  },

  // ── Creator-side "Require approval before publishing" ──────────────────────
  // Owner 2026-10-22: "make require approval off by defualt instead of on". The
  // toggle defaults OFF, so `?state=off` IS the composer as it opens. The `on`
  // capture drives the REAL toggle rather than feeding a different fixture, so
  // it proves the interaction produces the state (Post now locks out, the
  // schedule label is relabelled) rather than proving a prop.
  {
    slug: "batch-results-review-links",
    path: "/review/harness/batch-results-review-links",
    settleMs: 300,
  },
  {
    slug: "planner-creator-approval-on",
    path: "/review/harness/planner-creator-approval?state=on",
    settleMs: 500,
    action: async (page) => {
      const toggle = page.getByTestId("creator-require-approval-toggle");
      await toggle.scrollIntoViewIfNeeded();
      await toggle.click();
      await page.waitForTimeout(250);
    },
  },
  {
    slug: "planner-creator-approval-off",
    path: "/review/harness/planner-creator-approval?state=off",
    settleMs: 500,
    action: async (page) => {
      await page
        .getByTestId("creator-require-approval-toggle")
        .scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "planner-creator-approval-held",
    path: "/review/harness/planner-creator-approval?state=held",
    settleMs: 600,
  },

  // ── The EXISTING-post toggle (owner bug 2026-07-30) ──────────────────────
  // #1198 rendered the control only in the COMPOSE form, so a post that already
  // existed could not have its approval changed — the owner turned it on and
  // the review page still said "No approval needed". These three prove the
  // control now exists on a live post, reads the PERSISTED value rather than
  // the compose form's new-post default, and sits alongside (not instead of)
  // the release control on a held post.
  {
    slug: "planner-existing-approval-off",
    path: "/review/harness/planner-creator-approval?state=existing-off",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByTestId("existing-creator-require-approval-toggle")
        .scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    // Drives the REAL toggle rather than feeding the `existing-on` fixture, so
    // the capture proves the interaction produces the state (the post flips to
    // Pending approval and the release control appears) instead of proving a
    // prop was passed.
    slug: "planner-existing-approval-on",
    path: "/review/harness/planner-creator-approval?state=existing-off",
    settleMs: 600,
    action: async (page) => {
      const toggle = page.getByTestId("existing-creator-require-approval-toggle");
      await toggle.scrollIntoViewIfNeeded();
      await toggle.click();
      await page.waitForTimeout(400);
      await toggle.scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    // Owner 2026-10-17: once approved and scheduled, the toggle reads ON but is
    // greyed out with one line saying why (the route 409s switching it off).
    slug: "planner-existing-approval-approved-locked",
    path: "/review/harness/planner-creator-approval?state=existing-approved",
    settleMs: 600,
    action: async (page) => {
      // Centred, not "if needed": at desktop height the row sits on the fold,
      // so "if needed" leaves the helper line cut off below it.
      await page
        .getByTestId("existing-creator-require-approval-toggle")
        .evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(150);
    },
  },
  {
    // The held post at the toggle. Its companion `-banner` capture below shows
    // the release control on the SAME post — the two together are the "both
    // ways out" evidence; the slide-out scrolls internally, so no single
    // viewport can hold both.
    slug: "planner-existing-approval-held-toggle",
    path: "/review/harness/planner-creator-approval?state=held",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByTestId("existing-creator-require-approval-toggle")
        .scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "planner-existing-approval-held-banner",
    path: "/review/harness/planner-creator-approval?state=held",
    settleMs: 600,
    action: async (page) => {
      await page.getByTestId("self-held-banner").scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    // THE headline proof: click the toggle on a live SCHEDULED post and the
    // post becomes genuinely held — status badge flips to PENDING APPROVAL and
    // the "Waiting for approval" release banner appears. Before this change
    // there was no control to click at all.
    slug: "planner-existing-approval-becomes-held",
    path: "/review/harness/planner-creator-approval?state=existing-off",
    settleMs: 600,
    action: async (page) => {
      const toggle = page.getByTestId("existing-creator-require-approval-toggle");
      await toggle.scrollIntoViewIfNeeded();
      await toggle.click();
      await page.getByTestId("self-held-banner").waitFor({ timeout: 5000 });
      await page.getByTestId("self-held-banner").scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
    },
  },

  // ── The TARGET-LESS DRAFT (owner bug 2026-07-30, round 3) ────────────────
  // The surface the owner was actually looking at, and the one neither #1198
  // nor #1199 covered. A planner-created row with ZERO targets takes the
  // `isBlankDraftMode` branch and renders the COMPOSE form — so the existing-
  // post toggle above never appears for it, and the compose toggle it DOES
  // render used to read local `useState(true)` regardless of the column.
  // Every earlier capture fixtured a post WITH targets, which is why two
  // rounds of screenshots looked right while the reported screen stayed wrong.
  {
    // The owner's row verbatim: `creatorRequireApproval` null. Must read OFF,
    // and the schedule field must say "Schedule" (not "Publish no earlier
    // than") because nothing is holding this post.
    slug: "planner-draft-approval-off",
    path: "/review/harness/planner-creator-approval?state=draft-off",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByTestId("creator-require-approval-toggle")
        .scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    // ⛳ WHAT A "+ Add" ROW LOOKS LIKE SINCE 2026-10-22 — approval is opt-in
    // (owner: "make require approval off by defualt instead of on"). POST
    // /api/posts/draft writes `creatorRequireApproval: NEW_POST_REQUIRE_APPROVAL`
    // (false) at creation, so the row opens with the toggle OFF. Before this
    // ruling the slug was `planner-draft-approval-fresh-default-on`.
    slug: "planner-draft-approval-fresh-default-off",
    path: "/review/harness/planner-creator-approval?state=draft-fresh",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByTestId("creator-require-approval-toggle")
        .scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    // The persisted-ON draft, fed as a fixture: toggle ON and the schedule
    // field relabelled, purely from the column.
    slug: "planner-draft-approval-persisted-on",
    path: "/review/harness/planner-creator-approval?state=draft-on",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByTestId("creator-require-approval-toggle")
        .scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
    },
  },
  {
    // THE headline proof for this round: click the compose toggle on the
    // owner's draft and it PERSISTS immediately (the stub applies the PATCH
    // and echoes the row back), so the control follows the SERVER rather than
    // a local optimistic flip. Before this change the click moved local state
    // only and was thrown away on close.
    slug: "planner-draft-approval-becomes-held",
    path: "/review/harness/planner-creator-approval?state=draft-off",
    settleMs: 600,
    action: async (page) => {
      const toggle = page.getByTestId("creator-require-approval-toggle");
      await toggle.scrollIntoViewIfNeeded();
      await toggle.click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="creator-require-approval-toggle"]')
            ?.getAttribute("aria-checked") === "true",
        undefined,
        { timeout: 5000 },
      );
      await toggle.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
    },
  },

  // ── Onboarding-roadmap "plan" step honest copy ("Open your planner") ────
  // Both load via a client-side stubbed fetch on mount.
  {
    slug: "onboarding-plan-step-card",
    path: "/review/harness/onboarding-plan-step-card",
    settleMs: 400,
  },
  {
    slug: "onboarding-plan-step-locked-nav",
    path: "/review/harness/onboarding-plan-step-locked-nav",
    settleMs: 400,
  },
  {
    // The locked reason ("Locked — Open your planner to unlock") only paints
    // on screen via the toast Sidebar fires on click of a locked item — the
    // title-attribute tooltip and sr-only span are both invisible in a
    // screenshot. Driven through a real click on the real "Dashboard" nav link.
    slug: "onboarding-plan-step-locked-nav-reason",
    path: "/review/harness/onboarding-plan-step-locked-nav",
    settleMs: 400,
    action: async (page) => {
      // `force: true` — the link is `aria-disabled` (not a real DOM
      // disabled state; it stays a clickable <a> with an onClick that
      // preventDefault()s and fires the toast), which Playwright's
      // actionability check otherwise refuses to click.
      await page.getByRole("link", { name: /Dashboard/i }).first().click({ force: true });
      await page.waitForTimeout(300);
    },
  },

  // ── Reference-video picker: preview sub-view on the SHARED body ──────────
  //
  // Owner report 2026-07-29: the picker's preview had no metrics and never
  // played inline, while the inspiration slide-outs did both — "The slide out
  // should be the same." Both preview sub-views now render `VideoDetailBody`.
  //
  // Each preview case CLICKS a real card rather than being handed a
  // pre-opened preview: the sub-view only exists as a result of that click,
  // and the panel's max-w-xl → max-w-5xl widening is driven by the same state
  // change. Feeding a fixture straight into the preview would prove the
  // fixture renders, not that the interaction produces the state.
  //
  // The player states are `preparing` / `unavailable` rather than `playing` —
  // Chromium here has no H.264 decoder and there is no ffmpeg to author a
  // WebM fixture, and these are the two states most first plays actually
  // reach (~38.5% production mirror coverage on this picker's first page).
  {
    slug: "picker-preview-catalogue-preparing",
    path: "/review/harness/inspiration-picker-preview?case=catalogue-preparing",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByRole("button", { name: /Preview 3 hooks that stopped/i })
        .click();
      await page.waitForTimeout(600);
    },
  },
  {
    slug: "picker-preview-catalogue-failed",
    path: "/review/harness/inspiration-picker-preview?case=catalogue-failed",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByRole("button", { name: /Preview 3 hooks that stopped/i })
        .click();
      await page.waitForTimeout(600);
    },
  },
  // The control: the GRID, still at max-w-xl. Widening the panel
  // unconditionally would strand this 2-column layout across 1024px.
  {
    slug: "picker-preview-catalogue-grid",
    path: "/review/harness/inspiration-picker-preview?case=catalogue-grid",
    settleMs: 600,
  },
  {
    slug: "picker-preview-campaign-preparing",
    path: "/review/harness/inspiration-picker-preview?case=campaign-preparing",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByRole("button", { name: /Preview Their best performing reel/i })
        .click();
      await page.waitForTimeout(600);
    },
  },
  {
    slug: "picker-preview-campaign-failed",
    path: "/review/harness/inspiration-picker-preview?case=campaign-failed",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByRole("button", { name: /Preview Their best performing reel/i })
        .click();
      await page.waitForTimeout(600);
    },
  },
  // SCROLLED variants. The panel's content lives in its own internal
  // `overflow-y-auto` div inside a `position: fixed` panel, so the outer
  // document never grows and a `fullPage` screenshot only ever shows
  // scroll-top 0 — never far enough to reach SCRIPT, which is the entire
  // point of moving it full-width beneath both columns.
  {
    slug: "picker-preview-catalogue-script-scrolled",
    path: "/review/harness/inspiration-picker-preview?case=catalogue-preparing",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByRole("button", { name: /Preview 3 hooks that stopped/i })
        .click();
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        document
          .querySelector('[data-testid="video-transcript-section"]')
          ?.scrollIntoView({ block: "center" });
      });
      await page.waitForTimeout(200);
    },
  },
  {
    slug: "picker-preview-campaign-script-scrolled",
    path: "/review/harness/inspiration-picker-preview?case=campaign-preparing",
    settleMs: 600,
    action: async (page) => {
      await page
        .getByRole("button", { name: /Preview Their best performing reel/i })
        .click();
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        document
          .querySelector('[data-testid="video-transcript-section"]')
          ?.scrollIntoView({ block: "center" });
      });
      await page.waitForTimeout(200);
    },
  },

  // ── The planner row's EDITING section (owner spec Q12.5, moved 2026-08-08)
  // The REAL `PostEditRequestPanel` on fixtures. It owns no transport, so there
  // is nothing to stub and nothing that can drift from the shipped component.
  //
  // ⚠️ These slugs replaced the `edit-request-*` set, which photographed the
  // standalone /editing board. Owner, 2026-08-08: "editing shouldnt be it's own
  // page. this should be built into the plan post flow and also the auto poster
  // slideout when I click on a row." The board is gone; the states it covered
  // are all still captured, in the surface the creator now meets them in.
  {
    slug: "planner-edit-request-entry",
    path: "/review/harness/planner-edit-request?case=entry",
  },
  {
    slug: "planner-edit-request-composing",
    path: "/review/harness/planner-edit-request?case=composing",
  },
  {
    // Q12.3 is 0.9%-adoption territory, so the reference-video requirement has
    // to READ as a precondition rather than as a late error. This is the
    // evidence: the refusal names it BEFORE any file can be accepted.
    slug: "planner-edit-request-no-reference",
    path: "/review/harness/planner-edit-request?case=no-reference",
  },
  {
    slug: "planner-edit-request-assembling",
    path: "/review/harness/planner-edit-request?case=assembling",
  },
  {
    // Q6 — the block is visible BEFORE the creator assembles anything, and the
    // way out of it (buy top-ups) is on the same screen.
    slug: "planner-edit-request-insufficient-credits",
    path: "/review/harness/planner-edit-request?case=insufficient-credits",
  },
  {
    // Q8 — a LITE creator must see NO balance, NO price and NO upsell. This
    // screenshot is the proof that none of those strings render.
    slug: "planner-edit-request-lite",
    path: "/review/harness/planner-edit-request?case=lite",
  },
  {
    // A delivery waiting to go onto the post, with the editor's own note about
    // the cut — the field the retired board carried on the wire and never drew.
    slug: "planner-edit-request-delivered",
    path: "/review/harness/planner-edit-request?case=delivered",
  },
  {
    // Every lifecycle state at once, including Q14's TWO distinct timeout
    // outcomes and the "send it again" way forward each of them offers.
    slug: "planner-edit-request-statuses",
    path: "/review/harness/planner-edit-request?case=statuses",
  },
  {
    // The REAL remove handler driven for real: the tray is the component's own
    // state machine, not a fixture that happens to render.
    slug: "planner-edit-request-tray-trimmed",
    path: "/review/harness/planner-edit-request?case=assembling",
    action: async (page) => {
      await page.getByRole("button", { name: /Remove whoosh-transition/i }).click();
      await page.waitForTimeout(200);
    },
  },

  // ── EDITOR marketplace (owner spec Q12.2 / Q12.4 / Q14) ──────────────────
  // The REAL `EditorMarketplaceBoard` on fixtures with an INJECTED clock, so
  // every countdown is byte-stable. `live` drives the REAL container over a
  // stubbed fetch, which is the only capture that proves the page is wired.
  {
    slug: "editor-marketplace-empty",
    path: "/review/harness/editor-marketplace?case=empty",
  },
  {
    slug: "editor-marketplace-populated",
    path: "/review/harness/editor-marketplace?case=populated",
  },
  {
    slug: "editor-marketplace-claimed",
    path: "/review/harness/editor-marketplace?case=claimed",
  },
  {
    slug: "editor-marketplace-delivered",
    path: "/review/harness/editor-marketplace?case=delivered",
  },
  {
    // Q14's TWO outcomes in one frame. THIS is the evidence that
    // "nobody claimed it" and "claimed then abandoned" do not collapse into
    // one grey cancelled row.
    slug: "editor-marketplace-timeouts",
    path: "/review/harness/editor-marketplace?case=timeouts",
  },
  {
    // Q15 — a team seat with no admin grant must be TOLD, not shown an empty
    // pool that reads as a broken page.
    slug: "editor-marketplace-inactive",
    path: "/review/harness/editor-marketplace?case=inactive",
  },
  {
    slug: "editor-marketplace-error",
    path: "/review/harness/editor-marketplace?case=error",
  },
  {
    // The REAL container, mounted and fetched. Needs a settle: the GET is a
    // client-side stub that never touches the network, so `networkidle`
    // resolves before the queue has rendered.
    slug: "editor-marketplace-live",
    path: "/review/harness/editor-marketplace?case=live",
    settleMs: 500,
  },
  {
    // LOSING THE RACE, driven through the REAL Claim button on the REAL
    // container. `r2` is the contested row, so this is the 409 branch — and it
    // must read as a normal outcome, never as the red failure tone.
    slug: "editor-marketplace-claim-lost",
    path: "/review/harness/editor-marketplace?case=live",
    settleMs: 500,
    action: async (page) => {
      const rows = page.getByTestId("editor-pool-row");
      await rows.nth(1).getByTestId("editor-claim-button").click();
      await page.getByTestId("editor-claim-lost").first().waitFor({ timeout: 5000 });
      await page.waitForTimeout(200);
    },
  },
  {
    // WINNING the race, same way: the row leaves "Open jobs" and appears under
    // "Your active jobs" with a deliver form — driven by the real button and
    // the real refetch, not by swapping a fixture.
    slug: "editor-marketplace-claim-won",
    path: "/review/harness/editor-marketplace?case=live",
    settleMs: 500,
    action: async (page) => {
      const rows = page.getByTestId("editor-pool-row");
      await rows.first().getByTestId("editor-claim-button").click();
      await page.waitForTimeout(500);
    },
  },
  {
    // The delivery CONFIRMATION, driven through the real file input and the
    // real Deliver button over the stubbed presign → PUT → deliver chain.
    //
    // ⚠️ The deliver panel now lives in the JOB SLIDE-OUT, not on the card —
    // owner's ask was a slide-out with "a place to upload the final video", and
    // one upload affordance rather than two. So the run opens the job first.
    slug: "editor-marketplace-delivered-confirmation",
    path: "/review/harness/editor-marketplace?case=claimed",
    action: async (page) => {
      await page.getByTestId("editor-open-deliver").first().click();
      await page.getByTestId("editor-deliver-form").waitFor({ timeout: 5000 });
      await page.getByTestId("editor-deliver-file").setInputFiles([
        { name: "final-cut.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(4096) },
      ]);
      await page.getByTestId("editor-deliver-button").click();
      await page.getByTestId("editor-deliver-done").first().waitFor({ timeout: 5000 });
      await page.waitForTimeout(200);
    },
  },
  {
    // THE SLIDE-OUT ITSELF, open on an unclaimed job: the reference video, the
    // brief, and the claim. Captured at the default width AND at 390 — a
    // `fixed` panel that runs past the viewport is CLIPPED, not scrolled, so a
    // page-level overflow check reads `scrollWidth - clientWidth === 0` and
    // cannot see it. It has to be looked at open, at mobile width.
    slug: "editor-marketplace-job-slideout",
    path: "/review/harness/editor-marketplace?case=populated",
    settleMs: 600,
    action: async (page) => {
      await page.getByTestId("editor-job-thumb").first().click();
      await page.getByTestId("editor-job-slideout").waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
    },
  },
  {
    // Hyper Credits balance card — every state a creator can land in, stacked
    // on one page. The LITE case (owner spec Q8) must render an EMPTY slot: no
    // balance, no price, no upsell.
    slug: "credits-balance",
    path: "/review/harness/credits-balance",
    settleMs: 300,
  },
  {
    // The REAL /credits page (app/credits/page.tsx) — the platform-aware
    // slider next to the pack cards, whose blurbs are now derived from the
    // same estimateCredits math instead of a hand-typed (and since-wrong)
    // string. Two fetches settle after networkidle (balance, packs), hence
    // the settle.
    slug: "credits-page",
    path: "/review/harness/credits-page",
    settleMs: 500,
  },
  // ═══ ADMIN vs CREATOR on the credit surfaces (2026-10-12) ═════════════════
  // An admin is never charged: "Unlimited" where a balance would be, "Included
  // for admins" where a price would be, no figure and no shortfall prompt. One
  // capture per (surface, account) so each crop is judged on its own; the
  // creator twin is there to prove the creator render did not move.
  ...(["admin", "creator"] as const).flatMap((who) =>
    (["card", "sidebar", "credits", "note", "boost"] as const).map((surface) => ({
      slug: `credits-unlimited-${surface}-${who}`,
      path: `/review/harness/credits-unlimited?who=${who}&surface=${surface}${
        surface === "credits" && who === "admin" ? "&plan=admin" : ""
      }`,
      settleMs: surface === "credits" ? 600 : 400,
    })),
  ),
  // ── The Niche tab + the campaign-scoped empty states (owner ask 2026-08-01:
  // "there should be a sort by campaign tab ... also a niche tab") ──────────
  //
  // All four drive the REAL tab row rather than being handed a pre-selected
  // tab: the tab set widening to FOUR is the thing at risk at 390px, and it is
  // only real if the row that wraps is the one a click produces.
  {
    slug: "picker-niche-grid",
    path: "/review/harness/inspiration-picker-preview?case=niche-grid",
    settleMs: 600,
    action: async (page) => {
      await page.getByRole("tab", { name: "Niche" }).click();
      await page.waitForTimeout(500);
    },
  },
  {
    // Niche resolved, library empty for it — must NOT read "no inspiration
    // videos yet" (false: the library is full, this niche isn't).
    slug: "picker-niche-empty",
    path: "/review/harness/inspiration-picker-preview?case=niche-empty",
    settleMs: 600,
    action: async (page) => {
      await page.getByRole("tab", { name: "Niche" }).click();
      await page.waitForTimeout(500);
    },
  },
  {
    // The campaign carries no niche at all.
    slug: "picker-niche-none",
    path: "/review/harness/inspiration-picker-preview?case=niche-none",
    settleMs: 600,
    action: async (page) => {
      await page.getByRole("tab", { name: "Niche" }).click();
      await page.waitForTimeout(500);
    },
  },
  {
    // The composer before its campaign step: four tabs, no campaign id. Opens
    // on "All" (never on a tab that can only apologise) — the click is what
    // shows the notice.
    slug: "picker-no-campaign-tab",
    path: "/review/harness/inspiration-picker-preview?case=no-campaign",
    settleMs: 600,
    action: async (page) => {
      await page.getByRole("tab", { name: "This UGC deal" }).click();
      await page.waitForTimeout(400);
    },
  },
  {
    slug: "picker-no-campaign-niche",
    path: "/review/harness/inspiration-picker-preview?case=no-campaign",
    settleMs: 600,
    action: async (page) => {
      await page.getByRole("tab", { name: "Niche" }).click();
      await page.waitForTimeout(400);
    },
  },
  {
    // …and the notice's chooser actually USED. Without this the two captures
    // above would only prove a dead-end renders nicely; the point of the
    // chooser is that the tab fills in place, without leaving the picker.
    slug: "picker-campaign-chosen-from-notice",
    path: "/review/harness/inspiration-picker-preview?case=no-campaign",
    settleMs: 600,
    action: async (page) => {
      await page.getByRole("tab", { name: "This UGC deal" }).click();
      await page.waitForTimeout(300);
      await pickSelect(page, page.getByTestId("picker-notice-campaign"), "Gym reels");
      await page.waitForTimeout(600);
    },
  },
  {
    // /settings editor roster — REAL CreatorEditorRoster behind stubbed
    // GET /api/creator/editors. Exists to prove the success/warning tokens
    // (Assigned chip + "yours" count) against both themes at 1440 and 390.
    slug: "creator-editor-roster",
    path: "/review/harness/creator-editor-roster",
    settleMs: 400,
  },
  {
    // /editor/queue — the surface that had NO capture at all, which is why the
    // `text-[var(--accent)]` contrast defect survived here. The populated case
    // is the one the contrast review is read from: it puts the rugc-code badge,
    // the "Reference video" link, the "Footage ready" badge and the amber
    // revision note in one frame, each against its own background.
    slug: "editor-queue-populated",
    path: "/review/harness/editor-queue?case=populated",
    settleMs: 300,
  },
  {
    slug: "editor-queue-empty",
    path: "/review/harness/editor-queue?case=empty",
    settleMs: 300,
  },
  {
    // The failed-load banner. Captured because it is the one element on this
    // page still coloured with a fixed Tailwind step rather than a theme token,
    // so it is exactly where a light-theme contrast regression would reappear.
    slug: "editor-queue-error",
    path: "/review/harness/editor-queue?case=error",
    settleMs: 300,
  },

  // ═══ Planner tab, 2026-08-02 (rows + toolbar) ═══════════════════════════
  // All three of the owner's changes land on ONE surface (the real
  // PostPlannerTable), so the base capture carries all three at once: no
  // "+ Attach video" link under any row title, the phase pill's resting
  // state, and the single compact "Group & sort" trigger where two native
  // selects used to sit.
  {
    slug: "planner-rows-and-toolbar",
    path: "/review/harness/planner-targetless-status",
    settleMs: 400,
  },
  // ═══ Row-delete undo popup (owner, 2026-08-13) ══════════════════════════
  // Click the real row-level X (delete) icon, then wait 2s of the 5s undo
  // window — leaves the countdown ring visibly PARTIAL (not full, not
  // empty), which is the only frame that proves it reads as a countdown at
  // all. The harness's stubbed fetch resolves any /api/posts/* call
  // instantly, so nothing here is a real DELETE.
  {
    slug: "planner-delete-undo-popup",
    path: "/review/harness/planner-targetless-status",
    settleMs: 400,
    action: async (page) => {
      await page.getByLabel("Delete this post").first().click();
      await page.waitForTimeout(2000);
    },
  },
  // ═══ Editing is just a stage (owner, 2026-10-13) ══════════════════════════
  // Owner: *"I should be able to drag whatever I want to editing, it's just a
  // stage"*. The phase menu once greyed Editing out ("send your clips to your
  // editor"). Pick Editing in the REAL picker on a row: the row must move with
  // no refusal. The open menu is `planner-phase-picker-open` below. The
  // harness's stubbed fetch answers the PATCH.
  {
    slug: "planner-phase-picker-moved-to-editing",
    path: "/review/harness/planner-targetless-status",
    settleMs: 400,
    viewports: ["desktop"],
    action: async (page) => {
      await page.locator('[aria-label^="Change creative phase, currently"]').first().click();
      await page.getByRole("menuitem", { name: /Editing/ }).click();
      await page.waitForTimeout(800);
    },
  },
  // Same interaction under `prefers-reduced-motion: reduce` — the ring must
  // still show a genuine (stepped) countdown, never a spinning animation.
  // Desktop only: the reduced-motion branch is about the ring's own motion,
  // not layout, so one viewport is enough to prove the swap happened.
  {
    slug: "planner-delete-undo-popup-reduced-motion",
    path: "/review/harness/planner-targetless-status",
    settleMs: 400,
    viewports: ["desktop"],
    reducedMotion: true,
    action: async (page) => {
      await page.getByLabel("Delete this post").first().click();
      await page.waitForTimeout(2000);
    },
  },
  // Owner, 2026-08-13: reposition to bottom-CENTER with an eased slide-in /
  // slide-out. Three rapid deletes stack — proves centered stacking survives
  // multiple cards, most recent still on top, and that none of them overflow
  // a 390px viewport.
  {
    slug: "planner-delete-undo-stack",
    path: "/review/harness/planner-targetless-status",
    settleMs: 400,
    action: async (page) => {
      const deleteButton = page.getByLabel("Delete this post");
      await deleteButton.first().click();
      await page.waitForTimeout(200);
      await deleteButton.first().click();
      await page.waitForTimeout(200);
      await deleteButton.first().click();
      await page.waitForTimeout(400);
    },
  },
  {
    // The combined menu OPEN — the only frame that proves both axes are still
    // reachable, and the only one that shows the checked radio state.
    slug: "planner-view-control-open",
    path: "/review/harness/planner-targetless-status",
    settleMs: 400,
    action: async (page) => {
      await page.getByTestId("planner-view-control").click();
      await page.waitForTimeout(300);
    },
  },
  {
    // HOVER on the phase pill — the ring/chevron reveal fires almost
    // instantly. Driven through the real pointer rather than a forced class,
    // because the whole point is that `:hover` produces a visible change — a
    // fixture with the styles baked in would prove nothing. Desktop only:
    // there is no hover on a touch viewport, which is precisely why the same
    // affordance is also captured on FOCUS below. NOTE: 300ms of hover
    // exceeds `HOVER_OPEN_DELAY_MS` (140ms), so this frame also shows the
    // menu open by the time of capture — the dedicated
    // `planner-phase-picker-hover-open` surface below is what actually
    // proves and checks that open; this one is just the ring/chevron reveal.
    slug: "planner-phase-pill-hover",
    path: "/review/harness/planner-targetless-status",
    settleMs: 400,
    viewports: ["desktop"],
    action: async (page) => {
      await page.getByTestId("phase-pill").first().hover();
      await page.waitForTimeout(300);
    },
  },
  {
    // The KEYBOARD half of the same affordance. Tab to the pill and the ring +
    // chevron must appear exactly as they do on hover — this is the frame that
    // would have caught the review-page eye-icon bug (hover-only reveal) twice
    // over.
    slug: "planner-phase-pill-focus",
    path: "/review/harness/planner-targetless-status",
    settleMs: 400,
    action: async (page) => {
      await page.evaluate(() => {
        const pill = document.querySelector('[data-testid="phase-pill"]');
        (pill?.closest("button") as HTMLButtonElement | null)?.focus();
      });
      // focus-visible needs a keyboard modality signal, not a scripted focus.
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await page.waitForTimeout(300);
    },
  },
  {
    // Owner report (2026-08-13): "the hover on the status row isn't
    // displaying a thing for the other options" — hovering the phase pill
    // only ever revealed the ring/chevron affordance (see
    // `planner-phase-pill-hover` above); the menu itself required a click.
    // Driving the real pointer is the point — a fixture cannot prove that
    // hovering opens anything, only that click does (which is what
    // `planner-phase-picker-open` below already proved). Desktop only:
    // there is no hover on a touch viewport.
    slug: "planner-phase-picker-hover-open",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    viewports: ["desktop"],
    action: async (page) => {
      const pill = page.getByTestId("phase-pill").first();
      await pill.hover();
      // HOVER_OPEN_DELAY_MS (140ms) plus settle for the framer-motion
      // entrance and the position-measurement layout effect.
      await page.waitForTimeout(700);
      const menu = page.getByRole("menu");
      await menu.waitFor({ state: "visible", timeout: 2000 });

      // Checkable, not eyeballed: the menu must open BELOW the chip, never
      // over it — the #1297/#1298/#1299 invisible/overlapping-popover class
      // of bug returning here would be exactly this silently passing.
      const pillBox = await pill.boundingBox();
      const menuBox = await menu.boundingBox();
      if (!pillBox || !menuBox) {
        throw new Error(
          "planner-phase-picker-hover-open: pill or menu bounding box missing",
        );
      }
      if (menuBox.y < pillBox.y + pillBox.height) {
        throw new Error(
          `planner-phase-picker-hover-open: menu top (${menuBox.y}) is above the chip's bottom edge (${pillBox.y + pillBox.height}) — it is covering the chip, not opening below it.`,
        );
      }

      // The first option must be a real, hit-testable element inside the
      // menu — proof the menu rendered POPULATED rather than empty or
      // behind the row.
      const firstOption = menu.getByRole("menuitem").first();
      const optBox = await firstOption.boundingBox();
      if (!optBox) {
        throw new Error(
          "planner-phase-picker-hover-open: first menu option has no bounding box",
        );
      }
      const cx = optBox.x + optBox.width / 2;
      const cy = optBox.y + optBox.height / 2;
      const hitsMenu = await page.evaluate(
        ({ cx, cy }) => {
          const el = document.elementFromPoint(cx, cy);
          return el ? el.closest('[role="menu"]') !== null : false;
        },
        { cx, cy },
      );
      if (!hitsMenu) {
        throw new Error(
          "planner-phase-picker-hover-open: first option's centre does not hit-test inside the menu",
        );
      }
    },
  },
  {
    // Placement fix regression evidence (owner report, 2026-08-13): the
    // phase menu (StatusPicker) used to open ON TOP of the pill instead of
    // below it. Driven through a real click, which is the OTHER way in
    // (hover-open is proven by `planner-phase-picker-hover-open` above).
    // First row: plenty of room below, so this is the normal case.
    slug: "planner-phase-picker-open",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    action: async (page) => {
      await page.getByTestId("phase-pill").first().click();
      await page.waitForTimeout(300);
    },
  },
  {
    // Same menu, but the LAST row — scrolled near the bottom of the 900px
    // viewport, where flipping ABOVE the trigger is the correct behaviour.
    // Proves the fix didn't just force "always below" and push the menu
    // off-screen.
    slug: "planner-phase-picker-open-bottom",
    path: "/review/harness/auto-poster?tab=planner",
    settleMs: 900,
    viewports: ["desktop"],
    action: async (page) => {
      // Same "flush against the bottom edge" scroll as the date-picker's
      // bottom capture above — Locator.click() would otherwise scroll the
      // pill fully into view instead of leaving it hard against the edge.
      const pill = page.getByTestId("phase-pill").last();
      await pill.evaluate((el) => el.scrollIntoView({ block: "end" }));
      const box = await pill.boundingBox();
      if (!box) throw new Error("phase pill not found for bottom-of-viewport capture");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(300);
    },
  },
  // ═══ Scheduled post whose accepted cut plays ONCE (owner 2026-10-16) ═══
  {
    slug: "planner-slideout-editor-cut-scheduled",
    path: "/review/harness/planner-editor-cut?state=scheduled",
    settleMs: 1200,
    action: async (page: Page) => {
      await page.getByTestId("editor-delivery-card").scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
    },
  },
  // ═══ Editor jobs list: each job names its deal (brand), owner 2026-10-16 ═══
  {
    slug: "editor-jobs-brand",
    path: "/review/harness/editing-jobs?case=long",
    settleMs: 700,
  },
  // ═══ Planner draft with an editor's delivered cut: before / after Use ═══
  ...(["before", "after"] as const).map((state) => ({
    slug: `planner-slideout-editor-cut-${state}`,
    path: "/review/harness/planner-editor-cut",
    settleMs: 700,
    action: async (page: Page) => {
      if (state === "after") {
        await page.getByTestId("editor-delivery-use").click();
        await page.getByText("Your editor's cut, ready to schedule").waitFor();
      }
      await page.getByText("Final video", { exact: true }).first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
    },
  })),
  {
    // The slide-out state the row link used to be the ONLY way into: a
    // SCHEDULED post with targets and no video. Without the card added in this
    // change this frame has no attach control at all.
    slug: "planner-slideout-attach-video",
    path: "/review/harness/planner-attach-video",
    settleMs: 700,
  },
  {
    // …and the panel it opens (the same upload/Drive panel the replace flow
    // uses), driven through the real button.
    slug: "planner-slideout-attach-video-panel",
    path: "/review/harness/planner-attach-video",
    settleMs: 700,
    action: async (page) => {
      await page
        .getByTestId("attach-video-empty-state")
        .getByRole("button", { name: /Attach video/i })
        .click();
      await page.waitForTimeout(400);
    },
  },
  {
    // The "UGC Deal" picker, closed. Only exists when no campaign is bound.
    slug: "planner-slideout-ugc-deal-closed",
    path: "/review/harness/planner-ugc-deal-picker",
    settleMs: 900,
  },
  {
    // …and OPEN, which is the frame that matters. The menu is portalled to
    // document.body and has to paint ABOVE the slide-out panel; at shadcn's
    // stock z-50 it opened behind it and the user saw nothing (2026-08-10).
    // A screenshot is the only artefact that shows the difference — the DOM
    // is identical either way. `e2e/visual/ugc-deal-dropdown-audit.mjs`
    // asserts it; this captures it.
    slug: "planner-slideout-ugc-deal-open",
    path: "/review/harness/planner-ugc-deal-picker",
    settleMs: 900,
    action: async (page) => {
      await page.getByRole("combobox").first().click();
      await page.waitForTimeout(400);
    },
  },

  // ═══ SELF-SERVE EDITOR SIGNUP + THE OWNER'S APPROVAL QUEUE (2026-08-11) ═══
  // Owner: *"they should be able to just sign up to Ripple and then start
  // editing… then I manually approve them."*
  {
    // ⚠️ THE PAIR TO LOOK AT IS "PENDING" AND "REVOKED". They come from
    // different columns (`approvedAt` vs `active`) and the worst available bug
    // is showing one of them the other's message — so they must not be
    // mistakable on screen.
    slug: "become-editor-states",
    path: "/review/harness/become-editor",
  },
  // The applicant form's pickers follow the page direction (one Radix
  // DirectionProvider in EditorDirection): Urdu right to left, English left
  // to right, trigger AND the open menu. The open shot is `<slug>-open`.
  ...(["ur", "en"] as const).map((locale) => ({
    slug: `become-editor-direction-${locale}`,
    path: "/review/harness/become-editor",
    settleMs: 400,
    action: async (page: Page) => {
      await page.evaluate((l) => localStorage.setItem("ripple.editor.locale", l), locale);
      await page.reload({ waitUntil: "networkidle" });
      const want = locale === "ur" ? "rtl" : "ltr";
      await page.waitForFunction((d) => document.documentElement.dir === d, want);
      const trigger = page.getByTestId("become-editor-state-none").locator("#ea-country");
      await trigger.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, -120));
      await trigger.click();
      const listbox = page.getByRole("listbox");
      await listbox.waitFor();
      await page.waitForTimeout(500);
      const dirs = {
        html: await page.evaluate(() => document.documentElement.dir),
        trigger: await trigger.getAttribute("dir"),
        listbox: await listbox.getAttribute("dir"),
      };
      console.log(`[direction] ${locale} ${JSON.stringify(dirs)}`);
      if (dirs.trigger !== want || dirs.listbox !== want) {
        throw new Error(`[direction] ${locale}: expected ${want}, got ${JSON.stringify(dirs)}`);
      }
      const vp = (page.viewportSize()?.width ?? 0) < 768 ? "mobile" : "desktop";
      const theme = (await page.evaluate(() => document.documentElement.classList.contains("dark")))
        ? "dark"
        : "light";
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `become-editor-direction-${locale}-open--${vp}--${theme}.png`),
      });
      await page.keyboard.press("Escape");
    },
  })),
  {
    // Three row states in ONE table, pending sorted to the TOP. A queue that
    // sorts its decisions in among everything else stops being worked.
    slug: "admin-editors-approval",
    path: "/review/harness/admin-editors-approval",
    settleMs: 400,
  },

  // ═══ Drive auto-post: the folder's RAIL choice (owner, 2026-08-14) ═══════
  // *"For Google Drive I should be able to choose whether post should be
  // posted normally or boosted depending on the campaign status"*. The control
  // is DESIGNED to render three different ways, so all three are captured. The
  // real campaign <select> is driven rather than pre-selected — the control
  // only mounts after a campaign is chosen.
  ...(["boosted", "normal", "ineligible", "railLocked", "creditShort"] as const).map((world) => ({
    slug: `drive-rail-choice-${world}`,
    path: `/review/harness/drive-rail-choice?world=${world}`,
    settleMs: 400,
    action: async (page: Page) => {
      // ⛳ RE-EXPRESSED 2026-09-02: the deal picker is a Radix `Select`
      // mounting `DealOptionRow` now, not a native `<select>` (owner: *"the
      // selector shouldnt be a default selector, use the same selector
      // components as the posting flow"*). Its options only exist once the
      // trigger is open, so the control is CLICKED rather than
      // `selectOption`-ed. Same deal is chosen; same states follow.
      await page.getByTestId("drive-campaign-select").click();
      await page.getByRole("option", { name: /Sleep Gummies/ }).click();
      // The rail control sits under the "Post to" heading; wait for the
      // section, then let the gate fetch settle so the screenshot is never of
      // a loading shell.
      await page
        .getByRole("heading", { name: "Post to", exact: true })
        .first()
        .waitFor();
      await page.waitForTimeout(800);
      const rail = page.getByTestId("drive-premium-rail-toggle-block");
      if ((await rail.count()) > 0) {
        throw new Error(
          `drive-rail-choice-${world}: folder rail toggle is gone; campaign owns the rail`,
        );
      }
    },
  })),

  // Admin → Boosted accounts: deal picker grouped by creator (owner 2026-10-12).
  { slug: "admin-boosted-by-creator", path: "/review/harness/admin-boosted-by-creator" },

  // ═══ Admin per-user costs — sort + community/brand filters ═══
  // The REAL AdminCostsPerUserSection behind a stubbed transport that applies
  // the REAL comparator/filter, so each ordering below is the shipped logic.
  // The states are reached through the URL (which is also how they survive a
  // refresh) except the last two, which drive the real controls.
  {
    slug: "admin-costs-default",
    path: "/review/harness/admin-costs-sorting",
    // A wide admin table must scroll INSIDE its own container — never drag the
    // document sideways. Asserted rather than eyeballed, because at 390px the
    // difference is invisible in a screenshot until you try to scroll.
    action: async (page) => {
      const m = await page.evaluate(() => {
        const wrapper = document.querySelector("table")?.parentElement as HTMLElement | null;
        return {
          docScroll: document.documentElement.scrollWidth,
          docClient: document.documentElement.clientWidth,
          bodyScroll: document.body.scrollWidth,
          bodyClient: document.body.clientWidth,
          wrapperScrolls: wrapper ? wrapper.scrollWidth > wrapper.clientWidth : false,
        };
      });
      if (m.docScroll > m.docClient || m.bodyScroll > m.bodyClient) {
        throw new Error(
          `costs table makes the PAGE scroll sideways: doc ${m.docScroll}/${m.docClient}, ` +
            `body ${m.bodyScroll}/${m.bodyClient}`,
        );
      }
      console.log(
        `    [assert] page does not scroll sideways (doc ${m.docScroll}/${m.docClient}); ` +
          `table container scrolls: ${m.wrapperScrolls}`,
      );
    },
  },
  {
    slug: "admin-costs-highest-cost",
    path: "/review/harness/admin-costs-sorting?costSort=cost&costDir=desc",
  },
  {
    slug: "admin-costs-lowest-cost",
    path: "/review/harness/admin-costs-sorting?costSort=cost&costDir=asc",
  },
  {
    slug: "admin-costs-by-community",
    path: "/review/harness/admin-costs-sorting?costSort=community&costDir=asc",
  },
  {
    slug: "admin-costs-by-brand",
    path: "/review/harness/admin-costs-sorting?costSort=brand&costDir=asc",
  },
  {
    slug: "admin-costs-highest-usage",
    path: "/review/harness/admin-costs-sorting?costSort=usageCost&costDir=desc",
  },
  {
    // Filtered to ONE community — the subtotal line is the answer to "what is
    // this community costing me".
    slug: "admin-costs-filter-community",
    path: "/review/harness/admin-costs-sorting?costCommunity=Apex%20Creators",
  },
  {
    slug: "admin-costs-filter-brand",
    path: "/review/harness/admin-costs-sorting?costBrand=Northside%20Studio",
  },
  {
    // Driven through the REAL dropdown, not the URL — proves the control is
    // wired, not just that the query param is honoured.
    slug: "admin-costs-filter-brand-via-control",
    path: "/review/harness/admin-costs-sorting",
    action: async (page) => {
      await pickSelect(page, page.getByLabel("Brand"), "Lumen Skincare");
      await page.waitForTimeout(300);
    },
  },
  {
    // Driven through the REAL header button, and left focused so the
    // focus-visible ring on the full-cell target is in the shot.
    slug: "admin-costs-sort-via-header-click",
    path: "/review/harness/admin-costs-sorting",
    action: async (page) => {
      await page.getByRole("button", { name: /^Posts$/ }).click();
      await page.waitForTimeout(300);
    },
  },
  // ═══ Batch plan — the composer panel (prod/batch-plan-ui) ══════════════
  // The REAL `BatchPlanPanel` behind stubbed `BatchRunDeps`, driven through
  // its own controls. The states that matter here are the ones a single happy
  // screenshot would hide: fifty staged rows (is it a usable list or a wall?),
  // the over-long batch answered ONCE for the whole batch (never fifty-one
  // errors), the day-cap warning with its shortfall, a run in flight, and a
  // finished run with a retry.
  {
    slug: "batch-plan-source-empty",
    path: "/review/harness/batch-plan-panel",
    settleMs: 400,
  },
  {
    slug: "batch-plan-source-staged",
    path: "/review/harness/batch-plan-panel",
    settleMs: 400,
    action: (page) => stageBatchClips(page, 5),
  },
  {
    // ⛳ FIFTY ROWS. The bound itself, so "is this usable or is it a wall?" is
    // a thing that can be looked at rather than assumed.
    slug: "batch-plan-source-at-limit",
    path: "/review/harness/batch-plan-panel",
    settleMs: 400,
    action: (page) => stageBatchClips(page, 50),
  },
  {
    // ⛳ 51 — the bound applied to the WHOLE batch, BEFORE a single byte moves.
    // The shipped panel does not refuse the batch, it KEEPS 50 and says once
    // that the extras were dropped. Never fifty-one errors either way, and the
    // frame worth looking at is whether "50 videos staged." reads as a
    // deliberate answer rather than as files silently going missing.
    slug: "batch-plan-source-overflow-truncated",
    path: "/review/harness/batch-plan-panel",
    settleMs: 400,
    action: (page) => stageBatchClips(page, 51),
  },
  {
    // The day cap: a creator with two posts left staging five. It is a WARNING
    // on the plan screen, not a refusal on the source screen, so the shot has
    // to walk one step further in — and it carries the shortfall ("the last 3
    // won't be planned today"), which is the number to act on.
    slug: "batch-plan-cap-warning",
    path: "/review/harness/batch-plan-panel?gate=capped",
    settleMs: 400,
    action: async (page) => {
      await stageBatchClips(page, 5);
      await page.getByTestId("batch-continue").click();
      await page.waitForTimeout(300);
    },
  },
  {
    slug: "batch-plan-review-times",
    path: "/review/harness/batch-plan-panel",
    settleMs: 400,
    action: async (page) => {
      await stageBatchClips(page, 6);
      await page.getByTestId("batch-continue").click();
      await page.waitForTimeout(300);
    },
  },
  {
    // Mid-run. The stub ticks an upload to 40% and then HANGS, so the frame
    // holds still: a progress screenshot of a race is not evidence.
    slug: "batch-plan-running",
    path: "/review/harness/batch-plan-panel?run=slow",
    settleMs: 400,
    action: async (page) => {
      await stageBatchClips(page, 6);
      await page.getByTestId("batch-continue").click();
      await page.waitForTimeout(250);
      await page.locator("[data-batch-run]").click();
      await page.waitForTimeout(900);
    },
  },
  {
    // A finished run where the plan request was refused: every item failed
    // retryably, so the retry button is offered and says how many.
    slug: "batch-plan-done-retry",
    path: "/review/harness/batch-plan-panel?run=fail",
    settleMs: 400,
    action: async (page) => {
      await stageBatchClips(page, 6);
      await page.getByTestId("batch-continue").click();
      await page.waitForTimeout(250);
      await page.locator("[data-batch-run]").click();
      await page.getByTestId("batch-retry").waitFor({ timeout: 10_000 });
      await page.waitForTimeout(300);
    },
  },
  {
    // ⛳ FIVE LANDED, ONE DID NOT. A partial success that reads as a failure
    // is the other half of "never fifty errors", and it is the state a single
    // green or single red screenshot would hide.
    slug: "batch-plan-partial-success",
    path: "/review/harness/batch-plan-panel?run=partial",
    settleMs: 400,
    action: async (page) => {
      await stageBatchClips(page, 6);
      await page.getByTestId("batch-continue").click();
      await page.waitForTimeout(250);
      await page.locator("[data-batch-run]").click();
      // ⚠️ NOT `batch-summary` — that testid is live DURING the run too
      // ("N of M done."), so waiting on it screenshots the first frame of a
      // run instead of its result. Done only exists once the run is over.
      await page
        .getByRole("button", { name: "Done" })
        .waitFor({ timeout: 10_000 });
      await page.waitForTimeout(700);
    },
  },
  {
    // The entry itself: the third card on the Plan count screen, in situ.
    slug: "batch-plan-entry-card",
    path: "/review/harness/auto-poster",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /Plan I need to plan it/ }).click();
      await page.waitForTimeout(300);
    },
  },
  {
    slug: "analytics-platform-mix-views",
    path: "/review/harness/analytics-day-calendars",
    viewports: ["desktop"],
    settleMs: 500,
  },
  {
    slug: "analytics-platform-views-calendar",
    path: "/review/harness/analytics-day-calendars",
    viewports: ["desktop"],
    settleMs: 500,
    action: async (page) => {
      await page
        .getByRole("group", { name: "Views by platform view" })
        .getByRole("button", { name: "Calendar" })
        .click();
    },
  },
  {
    slug: "analytics-platform-videos-calendar",
    path: "/review/harness/analytics-day-calendars",
    viewports: ["desktop"],
    settleMs: 500,
    action: async (page) => {
      await page
        .getByRole("group", { name: "Videos by platform view" })
        .getByRole("button", { name: "Calendar" })
        .click();
    },
  },
  {
    slug: "finances-earnings-calendar",
    path: "/review/harness/finances-earnings-calendar",
    viewports: ["desktop"],
    settleMs: 500,
  },
  {
    // Owner, 2026-10-19: "money missed not posts missed". A month with no
    // earnings: every completed day must read "-$X lost", never "N missed".
    slug: "finances-earnings-calendar-empty",
    path: "/review/harness/finances-earnings-calendar?state=empty",
    settleMs: 500,
  },
  {
    // The last-resort floor: no rate anywhere still reads "-$X lost", never "-$0".
    slug: "finances-earnings-calendar-floor",
    path: "/review/harness/finances-earnings-calendar?state=floor",
    settleMs: 500,
  },
  {
    // Owner, 2026-10-19: month arrows must not refresh the whole card; and
    // 2026-10-20: never month A's figures under month B's label. The REAL
    // container, mid navigation: last month's own grid frame, a placeholder
    // in every figure, the card the same height.
    slug: "finances-earnings-calendar-navigating",
    path: "/review/harness/finances-earnings-calendar?state=live",
    settleMs: 300,
    action: async (page) => {
      await page.getByText("Lost this month").waitFor();
      await page.getByRole("button", { name: "Previous month" }).click();
      await page.locator("[role=grid][aria-busy=true]").waitFor();
    },
  },
  {
    // Owner, 2026-10-19: Projected income + Income earned so far replace Paid
    // days + Top video. The REAL container, current month, settled.
    slug: "finances-earnings-calendar-live",
    path: "/review/harness/finances-earnings-calendar?state=live",
    settleMs: 300,
    action: async (page) => {
      await page.getByText("Base pay × daily target × 30 days").waitFor();
      await page.getByText("Projected income").scrollIntoViewIfNeeded();
    },
  },
  {
    // Owner, 2026-10-21: "base pay * vid target * 30 days". The deal page's
    // income outlook, fed by the REAL month function for a deal like the
    // owner's (created the 7th of this month, 5/day) at the harness card's
    // $25 base pay: "150 posts max × $25.00".
    slug: "deal-income-outlook-month",
    path: "/review/harness/deal-revenue-gap?earnings=some",
    settleMs: 300,
    action: async (page) => {
      await stubDealOutlook(page);
      await page.getByTestId("campaign-income-outlook").scrollIntoViewIfNeeded();
    },
  },
  {
    // ...and once last month's read lands.
    slug: "finances-earnings-calendar-prev-settled",
    path: "/review/harness/finances-earnings-calendar?state=live",
    settleMs: 300,
    action: async (page) => {
      await page.getByText("Lost this month").waitFor();
      await page.getByRole("button", { name: "Previous month" }).click();
      await page.evaluate(() =>
        (window as unknown as { __releaseCalendar: () => void }).__releaseCalendar(),
      );
      await page.locator("[role=grid]:not([aria-busy])").waitFor();
    },
  },
  {
    slug: "finances-earnings-over-time",
    path: "/review/harness/finances-earnings-calendar",
    viewports: ["desktop"],
    settleMs: 500,
    action: async (page) => {
      await page
        .getByRole("group", { name: "Earnings view" })
        .getByRole("button", { name: "Over time" })
        .click();
    },
  },
  {
    // The REAL /finances page, Current lens, default All Time. One home per
    // figure (owner, 2026-10-20): Total Earned, Avg per Video, Total Videos,
    // Profit; no This Month, no lone Money Lost, calendar without Avg / video.
    slug: "finances-profit-row",
    path: "/review/harness/finances-expenses",
    settleMs: 1200,
  },
  {
    // ...and the Projected lens.
    slug: "finances-projected-lens",
    path: "/review/harness/finances-expenses",
    settleMs: 1200,
    action: async (page) => {
      await page
        .getByRole("group", { name: "Income view" })
        .getByRole("button", { name: "Projected" })
        .click();
      await page.getByText("Projected · All Time").waitFor();
      await page.waitForTimeout(900); // the four cards stagger in
    },
  },
  // ═══ Standalone inspiration transcription tool (feat/inspiration-transcribe) ═══
  // The REAL TranscribeUrlPanel in six states at once: empty, the 202 poll,
  // a returned transcript, an exhausted daily ASR budget (must read as
  // "try later" and drop the Retry control), the TikTok download-quota
  // refusal rendered verbatim (Retry KEPT), and a private/deleted post.
  // `settleMs` covers the harness driving the real input + submit and the
  // panel's two client-stubbed fetches settling — `networkidle` cannot see
  // them because nothing reaches the network.
  {
    slug: "inspiration-transcribe-url",
    path: "/review/harness/inspiration-transcribe-url",
    settleMs: 700,
  },
  // ═══ Activity Log — humanised publish failures ═══════════════════════════
  // The owner's own post showed ~900 characters of Google RPC internals (our
  // Google Cloud project number included) and an internal database id in the
  // creator-facing Activity Log. A REAL import of summarizePostLogMessage, so
  // the sentences cannot drift from what ships, over verbatim production
  // payloads: a YouTube project-wide upload-quota 429, TikTok's app-wide
  // reached_active_user_cap, and a dead Meta credential. The "before" column
  // is the raw row, so a capture proves the difference instead of asserting
  // it. The second slug drives the REAL <details> toggles open, proving the
  // full payload is still one click away for support.
  {
    slug: "activity-log-summary",
    path: "/review/harness/activity-log-summary",
  },
  {
    slug: "activity-log-summary-expanded",
    path: "/review/harness/activity-log-summary",
    action: async (page) => {
      await page.evaluate(() => {
        document
          .querySelectorAll("[data-testid='after'] details")
          .forEach((d) => d.setAttribute("open", ""));
      });
      await page.waitForTimeout(150);
    },
  },
  // ═══ The creator's optional note to an editor (2026-10-12) ═══════════════
  // Owner: *"notes for each job in every flow that allows me to send stuff to
  // editors"*. The note is TYPED by driving the real textarea, so the capture
  // proves the field takes text, not that a fixture renders.
  {
    slug: "handoff-note-single-named",
    path: "/review/harness/editor-handoff-notes?state=single",
    settleMs: 400,
    action: async (page) => {
      await page.getByLabel("Notes for your editor (optional)").fill(HANDOFF_NOTE);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "handoff-note-several-named",
    path: "/review/harness/editor-handoff-notes?state=several",
    settleMs: 400,
    action: async (page) => {
      await fillHandOffBoard(page, 2);
      const notes = page.locator("textarea[data-testid^='batch-video-note-']");
      await notes.nth(0).fill("Open on the reveal. Keep it under 20 seconds.");
      await notes.nth(1).fill("Slower cuts here, let the texture shot breathe.");
      await page.mouse.move(0, 0);
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "handoff-note-several-pool",
    path: "/review/harness/editor-handoff-notes?state=pool",
    settleMs: 400,
    action: async (page) => {
      await fillHandOffBoard(page, 2);
      await page.getByTestId("batch-send-pool-note").fill("Same pacing on both. Trending audio, low under my voice.");
      await page.mouse.move(0, 0);
      await page.waitForTimeout(150);
    },
  },
  {
    slug: "handoff-note-editor-detail",
    path: "/review/harness/editor-handoff-notes?state=editor",
    settleMs: 900,
  },
  {
    slug: "handoff-note-editor-board",
    path: "/review/harness/editor-handoff-notes?state=editor-board",
    settleMs: 600,
  },
  // ═══ Discord rejoin announcement: variants A-D, member (empty), stacked ═══
  ...(["a", "b", "c", "d", "member", "stacked"] as const).map((state) => ({
    slug: `discord-rejoin-banner-${state}`,
    path: `/review/harness/discord-rejoin-banner?state=${state}`,
    settleMs: 500,
  })),
  // ═══ Every other BannerRow surface that had a harness page but no capture ═══
  // The two sibling `centered` rows, the deal-window row, and the identity rows
  // (three stacked in the shell chrome, plus the preview-role row on its own).
  ...(["unlinked", "stacked"] as const).map((state) => ({
    slug: `discord-link-deadline-banner-${state}`,
    path: `/review/harness/discord-link-deadline-banner?state=${state}`,
    settleMs: 500,
  })),
  ...(["no-channel", "channel", "stacked"] as const).map((state) => ({
    slug: `v2-launch-banner-${state}`,
    path: `/review/harness/v2-launch-banner?state=${state}`,
    settleMs: 500,
  })),
  {
    slug: "deal-view-window-banner",
    path: "/review/harness/deal-view-window-banner?state=shown",
    settleMs: 400,
  },
  ...(["three-danger", "three-warning"] as const).map((banners) => ({
    slug: `app-chrome-banners-${banners}`,
    path: `/review/harness/app-chrome?banners=${banners}`,
    settleMs: 400,
  })),
  {
    slug: "view-as-leftovers",
    path: "/review/harness/view-as-leftovers",
    settleMs: 600,
  },
  // ── Lite / Pro / Max plan cards, no typeform (owner, 2026-10-23) ──────────
  // /pricing/decide through the live-subscriber harness (it stubs the one
  // GET /api/user/plan payload and mounts the REAL page). The trial offer
  // shows its buttons directly; "Choose a paid plan instead" opens the three
  // cards. Nothing here clicks a checkout.
  {
    slug: "pricing-decide-plans",
    path: "/review/harness/pricing-decide-live-subscriber?subscribed=0",
    settleMs: 800,
  },
  {
    slug: "pricing-decide-trial-new",
    path: "/review/harness/pricing-decide-live-subscriber?subscribed=0&offer=1",
    settleMs: 800,
  },
  {
    slug: "pricing-decide-trial-continuing",
    path: "/review/harness/pricing-decide-live-subscriber?subscribed=0&offer=1&continuing=1",
    settleMs: 800,
  },
  {
    slug: "pricing-decide-trial-then-plans",
    path: "/review/harness/pricing-decide-live-subscriber?subscribed=0&offer=1",
    settleMs: 800,
    action: async (page) => {
      await page.getByRole("button", { name: "Choose a paid plan instead" }).click();
      await page.waitForTimeout(500);
    },
  },
  // ── EDITING IS PART OF PRO AND MAX (2026-10-23) ──────────────────────────
  // A credit figure appears only on a send button past the month's included
  // edits; the buy action appears only on the over-limit refusal.
  {
    // PRO, in the allowance: "Send to editors", no figure, no balance readout.
    slug: "planner-edit-request-pro-in-limit",
    path: "/review/harness/planner-edit-request?case=assembling",
  },
  {
    // PRO, 3 videos with 2 included: ONE paid, so "Send to editors · 4 credits".
    slug: "planner-edit-request-pro-over-limit-credits",
    path: "/review/harness/planner-edit-request?case=multi-composing",
  },
  ...(["pool-in-limit", "pool-over-limit", "pool-no-credits", "assigned"] as const).map(
    (kase) => ({
      slug: `edit-batch-send-${kase}`,
      path: `/review/harness/planner-edit-request/batch-send?case=${kase}`,
      settleMs: 500,
      action: async (page: Page) => {
        await fillHandOffBoard(page, 3);
        await page.waitForTimeout(300);
      },
    }),
  ),
  {
    // Uncharged vs charged: the "N credits charged" chip and the cancel
    // confirmation's refund sentence exist only on the charged card.
    slug: "edit-awaiting-final-video-charged-vs-not",
    path: "/review/harness/planner-edit-request/awaiting",
    settleMs: 400,
  },
  // ═══ Coach daily video target calendar (2026-10-23, request 3) ═══
  // The REAL CreatorTargetCalendar over a stubbed fetch: an active student's
  // month, the screenshot creator, the day popover and the post slideout.
  { slug: "creator-target-calendar", path: "/review/harness/creator-target-calendar", settleMs: 400 },
  { slug: "creator-target-calendar-new", path: "/review/harness/creator-target-calendar?state=new", settleMs: 400 },
  {
    slug: "creator-target-calendar-popover",
    path: "/review/harness/creator-target-calendar",
    settleMs: 400,
    action: async (page) => {
      await page.getByRole("button", { name: /^Saturday, October 10,/ }).click();
      await page.getByRole("list", { name: "Videos on October 10" }).waitFor();
    },
  },
  {
    slug: "creator-target-calendar-slideout",
    path: "/review/harness/creator-target-calendar",
    settleMs: 700,
    action: async (page) => {
      await page.getByRole("button", { name: /^Saturday, October 10,/ }).click();
      await page.getByRole("button", { name: /^Open video 2:/ }).click();
      await page.getByRole("dialog").waitFor();
    },
  },
  // ═══ Coach creator page, the whole page (2026-10-23) ═══
  // The REAL app/community/creators/[id]/page.tsx over a stubbed fetch:
  // S1 the screenshot creator, S2 an active student, S3 the post slideout,
  // S4 a send to a creator with no Discord channel, S5 View-as (no
  // composers), S6 sorted by Views on page 2, S7 a calendar day popover.
  // The 1200x900 production-width shots and the three layout measurements
  // are taken by the unit's own run (capture.ts only has 1440 and 390).
  { slug: "creator-detail-coach-s1-new", path: "/review/harness/creator-detail-coach?state=new", settleMs: 600 },
  { slug: "creator-detail-coach-s2-active", path: "/review/harness/creator-detail-coach", settleMs: 600 },
  {
    slug: "creator-detail-coach-s3-slideout",
    path: "/review/harness/creator-detail-coach",
    settleMs: 600,
    action: async (page) => {
      await page.getByTestId("creator-videos-card").locator("li > button").first().click();
      await page.getByRole("list", { name: "Feedback history" }).waitFor();
      await page.waitForTimeout(500);
    },
  },
  {
    slug: "creator-detail-coach-s4-no-channel",
    path: "/review/harness/creator-detail-coach?state=new",
    settleMs: 600,
    action: async (page) => {
      await page.getByTestId("creator-videos-card").locator("li > button").first().click();
      await page.getByRole("textbox", { name: "Feedback" }).fill("Open on the result, then show the routine.");
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByRole("status").filter({ hasText: "Not sent: no Discord channel" }).waitFor();
      await page.waitForTimeout(300);
    },
  },
  { slug: "creator-detail-coach-s5-readonly", path: "/review/harness/creator-detail-coach?view=readonly", settleMs: 600 },
  // The same student on the brand twin: coaching blocks, then the brand-only cards.
  { slug: "creator-detail-coach-brand-twin", path: "/review/harness/creator-detail-coach?twin=brand", settleMs: 800 },
  {
    slug: "creator-detail-coach-s6-views-page-2",
    path: "/review/harness/creator-detail-coach",
    settleMs: 600,
    action: async (page) => {
      const card = page.getByTestId("creator-videos-card");
      const tab = card.getByRole("button", { name: "Views", exact: true });
      if (await tab.isVisible()) await tab.click();
      else await pickSelect(page, card.getByRole("combobox", { name: "Videos sort" }), "Views");
      await card.getByRole("button", { name: "Next" }).click();
      await card.getByLabel("Videos page").filter({ hasText: /^13/ }).waitFor();
    },
  },
  {
    slug: "creator-detail-coach-s7-day-popover",
    path: "/review/harness/creator-detail-coach",
    settleMs: 600,
    action: async (page) => {
      await page.getByTestId("creator-target-calendar").getByRole("button", { name: /videos?, Hit,/ }).last().click();
      await page.getByRole("list", { name: /^Videos on / }).waitFor();
      await page.waitForTimeout(300);
    },
  },
  // S5b (2026-10-24): View-as INSIDE the slideout. The player is present, the
  // composer and the NO_CHANNEL line are not ("s5-readonly" shows the page only).
  {
    slug: "creator-detail-coach-s5b-readonly-slideout",
    path: "/review/harness/creator-detail-coach?view=readonly",
    settleMs: 600,
    action: async (page) => {
      await page.getByTestId("creator-videos-card").locator("li > button").first().click();
      await page.getByRole("dialog").waitFor();
      await page.getByTestId("video-detail-body").waitFor();
      await page.waitForTimeout(500);
    },
  },
];

const HANDOFF_NOTE =
  "Open on the reveal, not the unboxing.\nKeep it under 20 seconds and cut the part where I fumble the lid.";

/** Drop `count` clips into the Several organiser and file one per video. */
async function fillHandOffBoard(page: Page, count: number): Promise<void> {
  await page.setInputFiles(
    '[data-testid="batch-organise-input"]',
    Array.from({ length: count }, (_, i) => ({
      name: `clip-${i + 1}.webm`,
      mimeType: "video/webm",
      buffer: TINY_WEBM,
    })),
  );
  for (let i = 1; i < count; i += 1) {
    await page.getByTestId("batch-organise-new-video").click();
  }
  for (let i = 0; i < count; i += 1) {
    // Option 0 is "unassigned"; staged clip i goes to Video i+1.
    await pickSelect(page, page.getByTestId(`batch-assign-staged-${i + 1}`), i + 1);
  }
}

/**
 * Stage `count` clips through the batch panel's REAL file input.
 *
 * One `setInputFiles` call, because that is what a real multi-select is — and
 * because the panel's `addFiles` snapshots the live `FileList` before the
 * input is reset, which is exactly the code fifty separate calls would not
 * exercise.
 */
async function stageBatchClips(page: Page, count: number): Promise<void> {
  await page.setInputFiles(
    '[data-testid="batch-file-input"]',
    Array.from({ length: count }, (_, i) => ({
      name: `clip-${String(i + 1).padStart(2, "0")}.webm`,
      mimeType: "video/webm",
      buffer: TINY_WEBM,
    })),
  );
  await page.waitForTimeout(400);
}

/**
 * Optional slug filter: `npx tsx e2e/visual/capture.ts alert-groups` captures
 * just that surface. No arguments captures everything (the original behaviour).
 */
/**
 * Harness pages deleted with boosted posting (2026-10-21). Their SURFACES rows
 * are dropped here rather than hand-deleted one by one; a capture of one would
 * only be a 404.
 */
const RETIRED_HARNESSES: ReadonlySet<string> = new Set([
  "accounts-boosted-mark",
  "admin-boosted-by-creator",
  "boosted-crosspost-toggle",
  "boosted-deal-cost-snapchat",
  "boosted-facebook-crosspost-card",
  "boosted-facebook-crosspost-wizard",
  "boosted-inclusion-cap",
  "boosted-plan-lapse",
  "boosted-snapchat-admin",
  "boosted-snapchat-live-email",
  "boosted-snapchat-not-landed",
  "boosted-snapchat-surfaces",
  "boosted-snapchat-trial-reel",
  "boosted-trial-reel-refused",
  "drive-autopost-rail",
  "drive-rail-choice",
  "drive-snapchat",
  "planner-boosted-delete-lock",
  "planner-held-boosted",
]);
const LIVE_SURFACES = SURFACES.filter(
  (s) => !RETIRED_HARNESSES.has(s.path.split("/review/harness/")[1]?.split(/[?/]/)[0] ?? ""),
);

const SLUG_FILTER = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const SELECTED_SURFACES =
  SLUG_FILTER.length > 0
    ? LIVE_SURFACES.filter((s) => SLUG_FILTER.includes(s.slug))
    : LIVE_SURFACES;

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  // 390 is the default (iPhone 12-15). Overridable so a narrower device can be
  // checked without editing this file — 375 (iPhone SE/8) is the usual second
  // width, and it is the one that finds a header row that only just fits.
  {
    name: "mobile",
    width: Number(process.env.VISUAL_MOBILE_WIDTH ?? 390),
    height: Number(process.env.VISUAL_MOBILE_HEIGHT ?? 900),
  },
] as const;

const THEMES = ["light", "dark"] as const;

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      // Any HTTP response (even a 404) means the Next.js server is up.
      if (res.status > 0) return;
    } catch {
      // Not up yet — keep polling.
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Dev server did not respond at ${url} within ${timeoutMs}ms`);
}

function startDevServer(): ChildProcess {
  const child = spawn(
    "npx",
    ["next", "dev", "--port", String(PORT)],
    {
      cwd: path.join(__dirname, "..", ".."),
      env: { ...process.env, NODE_ENV: "development" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout?.on("data", (d) => process.stdout.write(`[next dev] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[next dev] ${d}`));
  return child;
}

async function main() {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });

  console.log(`Starting next dev on port ${PORT}...`);
  const server = startDevServer();
  const killServer = () => {
    if (server.pid) {
      try {
        process.kill(server.pid, "SIGTERM");
      } catch {
        /* already dead */
      }
    }
  };
  process.on("SIGINT", () => {
    killServer();
    process.exit(1);
  });

  let browser: Browser | undefined;
  try {
    await waitForServer(BASE_URL, 60_000);
    console.log("Dev server is up. Launching Chromium...");

    browser = await chromium.launch({ executablePath: CHROMIUM_PATH });

    const contexts: Record<(typeof THEMES)[number], BrowserContext> = {
      // `clipboard-write` so the REAL copy handler takes its real
      // `navigator.clipboard` path — without it the component silently falls
      // through to the legacy `execCommand` branch and the screenshot would be
      // evidence for a path most users never hit.
      light: await browser.newContext({ permissions: ["clipboard-write"] }),
      dark: await browser.newContext({ permissions: ["clipboard-write"] }),
    };
    // Seed localStorage BEFORE any page script runs, in each context, so
    // ThemeProvider's mount-time read picks it up on first paint.
    await contexts.dark.addInitScript(() => {
      window.localStorage.setItem("theme", "dark");
    });
    await contexts.light.addInitScript(() => {
      window.localStorage.setItem("theme", "light");
    });

    // ── NEVER let a harness run write to the database ────────────────────────
    // `.env.local` points at the PRODUCTION database (see the repo CLAUDE.md),
    // and `next dev` here uses it. The client-error reporter is the one route
    // a harness page can reach WITHOUT anybody intending it: a render crash in
    // any harnessed component POSTs to /api/client-errors, which upserts a
    // SystemAlert row. Intercept it at the network layer rather than in a page
    // stub, because the reporter can fire before any stub is installed (and
    // may use sendBeacon, which never sees a patched `window.fetch`).
    //
    // Blocking it also makes a crash LOUDER, not quieter: the 204 is logged
    // below so a run that crashed cannot be mistaken for a clean one.
    for (const ctx of Object.values(contexts)) {
      await ctx.route("**/api/client-errors", async (route) => {
        console.warn(
          "  ⚠ a harnessed page reported a CLIENT ERROR — the capture below is not clean",
        );
        await route.fulfill({ status: 204, body: "" });
      });
    }

    for (const surface of SELECTED_SURFACES) {
      for (const viewport of VIEWPORTS) {
        if (surface.viewports && !surface.viewports.includes(viewport.name)) {
          continue;
        }
        for (const theme of THEMES) {
          const page = await contexts[theme].newPage();
          // Surface page errors in the run log. A screenshot of an error
          // boundary is still a screenshot, and it is worth exactly nothing as
          // evidence unless the reason is visible in the transcript too.
          page.on("pageerror", (err) =>
            console.error(`  ✗ [pageerror] ${surface.slug}: ${err.message}`),
          );
          page.on("console", (msg) => {
            if (msg.type() === "error") {
              console.error(`  ✗ [console] ${surface.slug}: ${msg.text()}`);
            }
          });
          await page.setViewportSize({
            width: viewport.width,
            height: viewport.height,
          });
          // BEFORE navigating: the component reads the media query on mount.
          if (surface.reducedMotion) {
            await page.emulateMedia({ reducedMotion: "reduce" });
          }
          await page.goto(`${BASE_URL}${surface.path}`, {
            waitUntil: "networkidle",
          });
          if (surface.settleMs) await page.waitForTimeout(surface.settleMs);
          if (surface.action) await surface.action(page);

          // ── PROVE THE THEME ACTUALLY APPLIED ──────────────────────────────
          // Theming here is CLASS-BASED (`.dark` on <html>, set by
          // ThemeProvider from the localStorage seed above). Playwright's
          // `colorScheme` option is a NO-OP for it, so a "dark" screenshot that
          // silently rendered light is a real and previously-unnoticed failure
          // mode — the file name would still say `--dark`. Assert the painted
          // background instead of trusting the seed: bail loudly rather than
          // bank a mislabelled image as evidence.
          // ⚠️ KEEP THIS evaluate() TRIVIAL — no helper functions inside it.
          // This file runs under tsx/esbuild, which annotates nested function
          // declarations with a `__name(...)` helper that does NOT exist in the
          // page context; a luminance helper declared in here dies with
          // "ReferenceError: __name is not defined" and takes every capture
          // with it. Read the two raw values here, do the arithmetic in Node.
          const painted = await page.evaluate(() => ({
            bg: getComputedStyle(document.body).backgroundColor,
            rootClass: document.documentElement.className,
          }));
          const ground = readPaintedGround(painted.bg);

          // ⚠️ DO NOT PUT A COLOUR LITERAL BACK HERE. This assertion has gone
          // stale TWICE from exactly that, and each time it did not fail loudly
          // in a useful way — it failed on EVERY surface, so the harness stopped
          // producing evidence at all until someone noticed:
          //   · 2026-08-11 — V2.1 Signal/Grid (f5af3e57) repainted both grounds
          //     and orphaned `rgb(9, 9, 11)` / `rgb(247, 247, 248)`.
          //   · 2026-08-14 — V2.2.1 cooled the Night ground `#0B0905` -> `#070910`
          //     (a HUE change that held luminance), orphaning `rgb(11, 9, 5)`.
          // A pinned literal couples this gate to the palette, so every routine
          // retune breaks the tool that is supposed to verify the retune.
          //
          // What this check actually exists for is ONE failure mode: theming is
          // CLASS-based (`.dark` on <html>), so Playwright's `colorScheme` is a
          // no-op and a "dark" capture can silently render light while the file
          // name still says `--dark`. So assert THAT, directly — the applied
          // class, plus a ground whose luminance is on the right side of the
          // divide. Both are immune to hue and shade moves and neither is
          // lenient about the mix-up: the two grounds sit at opposite ends of
          // the scale (Night ~0.003, Day ~0.956), nowhere near the bound.
          //
          // The ground half lives in lib/design/painted-ground.ts BECAUSE
          // e2e/** is excluded from vitest — inline, it could never be tested,
          // and it shipped wrong three times. It also refuses a TRANSPARENT
          // body, which an earlier version read as black and banked as a valid
          // dark capture. See lib/__tests__/painted-ground.test.ts.
          const themeClassApplied = new RegExp(`(^|\\s)${theme}(\\s|$)`).test(
            painted.rootClass,
          );
          // ⛔ A `const expected = theme === "dark" ? "rgb(8, 9, 10)" : ...`
          // comparison stood here and the merge left it under the docblock that
          // exists to forbid it — the third time a pinned literal was welded
          // into this gate, and it was already welded onto the CLASS message
          // below. The class check IS the assertion that message describes.
          if (!themeClassApplied) {
            throw new Error(
              `[visual] ${surface.slug} ${viewport.name} ${theme}: <html> class is "${painted.rootClass}" and carries no "${theme}" — the theme did not apply, so this capture is not evidence.`,
            );
          }
          if (!ground.ok) {
            throw new Error(
              `[visual] ${surface.slug} ${viewport.name} ${theme}: body background ${ground.reason}, so this capture is not evidence.`,
            );
          }
          if (ground.isDark !== (theme === "dark")) {
            throw new Error(
              `[visual] ${surface.slug} ${viewport.name} ${theme}: body background is ${painted.bg} (luminance ${ground.luminance.toFixed(4)}), which is a ${ground.isDark ? "dark" : "light"} ground — the ${theme} theme did not paint, so this capture is not evidence.`,
            );
          }
          const filename = `${surface.slug}--${viewport.name}--${theme}.png`;
          const outPath = path.join(SCREENSHOT_DIR, filename);
          await page.screenshot({ path: outPath, fullPage: true });
          console.log(`  ✓ ${filename}`);
          await page.close();
        }
      }
    }

    console.log(`\nDone. Screenshots in ${SCREENSHOT_DIR}`);
  } finally {
    await browser?.close();
    killServer();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
