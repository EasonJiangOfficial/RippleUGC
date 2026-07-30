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
}

const SURFACES: Surface[] = [
  {
    slug: "creator-identity-cards",
    path: "/review/harness/creator-identity-cards",
  },
  {
    slug: "campaign-account-status",
    path: "/review/harness/campaign-account-status",
  },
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

  // ── Creator edit-request page (owner spec Q12.5) ─────────────────────────
  // The REAL `EditRequestBoard` on fixtures. It owns no transport, so there is
  // nothing to stub and nothing that can drift from the shipped component.
  { slug: "edit-request-empty", path: "/review/harness/edit-request-page?case=empty" },
  {
    // Q12.3 is 0.9%-adoption territory, so the reference-video requirement has
    // to READ as step one rather than as a late error. This is the evidence:
    // the step is highlighted, the hint is visible, and steps 2 and 3 are
    // visibly inert BEFORE the creator has done any work.
    slug: "edit-request-no-reference",
    path: "/review/harness/edit-request-page?case=no-reference",
  },
  {
    slug: "edit-request-assembling",
    path: "/review/harness/edit-request-page?case=assembling",
  },
  {
    // Q6 — the block REPLACES the composer instead of appearing after Send.
    slug: "edit-request-insufficient-credits",
    path: "/review/harness/edit-request-page?case=insufficient-credits",
  },
  {
    // Q8 — a LITE creator must see NO balance, NO price and NO upsell. This
    // screenshot is the proof that none of those strings render.
    slug: "edit-request-lite",
    path: "/review/harness/edit-request-page?case=lite",
  },
  {
    // Every lifecycle state at once, including Q14's TWO distinct timeout
    // outcomes and the delivered row's Add-to-Planner control.
    slug: "edit-request-statuses",
    path: "/review/harness/edit-request-page?case=statuses",
  },
  {
    // The REAL drop handler driven with a REAL DataTransfer, so the staged tray
    // is produced by the component's own state machine. Hand-feeding
    // `initialIngredients` would only prove a fixture renders.
    slug: "edit-request-dropped-files",
    path: "/review/harness/edit-request-page?case=no-reference",
    action: async (page) => {
      await page
        .getByTestId("edit-request-reference-input")
        .fill("https://www.tiktok.com/@nova/video/7412998877");
      await page.getByTestId("edit-request-file-input").setInputFiles([
        {
          name: "gym-bag-wide.mp4",
          mimeType: "video/mp4",
          buffer: Buffer.alloc(84_233_216 > 4096 ? 4096 : 4096),
        },
        {
          name: "whoosh-transition.mp3",
          mimeType: "audio/mpeg",
          buffer: Buffer.alloc(2048),
        },
      ]);
      await page.waitForTimeout(300);
    },
  },
  {
    // The Add button is INERT until a campaign is chosen (Q12.6: "The creator
    // needs to choose a campaign"), then live. Both halves driven for real.
    slug: "edit-request-add-campaign-chosen",
    path: "/review/harness/edit-request-page?case=statuses",
    action: async (page) => {
      const panel = page.getByTestId("edit-request-add-to-planner").first();
      await panel.scrollIntoViewIfNeeded();
      await panel.getByTestId("edit-request-campaign-select").selectOption("c2");
      await page.waitForTimeout(200);
    },
  },
  {
    // …and after Add: the control collapses to a confirmation, which is what
    // stops a second click from ever being offered.
    slug: "edit-request-added-to-planner",
    path: "/review/harness/edit-request-page?case=statuses",
    action: async (page) => {
      const panel = page.getByTestId("edit-request-add-to-planner").first();
      await panel.scrollIntoViewIfNeeded();
      await panel.getByTestId("edit-request-campaign-select").selectOption("c2");
      await panel.getByTestId("edit-request-add-button").click();
      await page.waitForTimeout(400);
    },
  },
];

/**
 * Optional slug filter: `npx tsx e2e/visual/capture.ts alert-groups` captures
 * just that surface. No arguments captures everything (the original behaviour).
 */
const SLUG_FILTER = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const SELECTED_SURFACES =
  SLUG_FILTER.length > 0
    ? SURFACES.filter((s) => SLUG_FILTER.includes(s.slug))
    : SURFACES;

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 900 },
] as const;

const THEMES = ["light", "dark"] as const;

/**
 * The theme is CLASS-BASED (`.dark` / `.light` on the root, driven by
 * ThemeProvider's localStorage read) — NOT `prefers-color-scheme`. So seeding
 * `localStorage.theme` is necessary but NOT sufficient evidence: if the class
 * never lands, or a surface hardcodes its own background, every "dark"
 * screenshot is a light screenshot with a dark filename and the whole
 * dark-mode review is worthless.
 *
 * This asserts the PAINTED pixel colour before each capture, so a mislabelled
 * screenshot fails the run instead of being filed as evidence. Dark paints
 * `rgb(9, 9, 11)`.
 */
async function assertPaintedTheme(
  page: Page,
  theme: "light" | "dark",
  slug: string,
  viewport: string,
): Promise<void> {
  // ⚠️ NO inner function declarations inside `page.evaluate`: this file runs
  // under `tsx`, and esbuild's keep-names transform wraps named function
  // expressions in a `__name(...)` helper that does not exist in the page's
  // realm ("ReferenceError: __name is not defined").
  const painted = await page.evaluate(() => {
    const root = document.documentElement;
    // The body usually paints; fall back to the root when it is transparent.
    const bodyBg = document.body
      ? getComputedStyle(document.body).backgroundColor
      : "";
    const rootBg = getComputedStyle(root).backgroundColor;
    const transparent =
      bodyBg === "" || bodyBg === "transparent" || bodyBg === "rgba(0, 0, 0, 0)";
    return {
      classes: root.className,
      background: transparent ? rootBg : bodyBg,
    };
  });

  const expectedClass = theme === "dark" ? "dark" : "light";
  const expectedBg = theme === "dark" ? "rgb(9, 9, 11)" : null;

  if (!painted.classes.split(/\s+/).includes(expectedClass)) {
    throw new Error(
      `[${slug}--${viewport}--${theme}] root class is "${painted.classes}" — expected to contain "${expectedClass}". ` +
        `The theme is class-based; without the class this screenshot is mislabelled.`,
    );
  }
  if (expectedBg && painted.background !== expectedBg) {
    throw new Error(
      `[${slug}--${viewport}--${theme}] painted background is ${painted.background}, expected ${expectedBg}. ` +
        `A dark-named screenshot that paints light is not evidence.`,
    );
  }
}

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

    for (const surface of SELECTED_SURFACES) {
      for (const viewport of VIEWPORTS) {
        if (surface.viewports && !surface.viewports.includes(viewport.name)) {
          continue;
        }
        for (const theme of THEMES) {
          const page = await contexts[theme].newPage();
          await page.setViewportSize({
            width: viewport.width,
            height: viewport.height,
          });
          await page.goto(`${BASE_URL}${surface.path}`, {
            waitUntil: "networkidle",
          });
          if (surface.settleMs) await page.waitForTimeout(surface.settleMs);
          if (surface.action) await surface.action(page);
          await assertPaintedTheme(page, theme, surface.slug, viewport.name);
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
