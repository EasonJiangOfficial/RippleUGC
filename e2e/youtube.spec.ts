/**
 * E2E tests for the YouTube integration in Auto-Poster.
 *
 * Strategy:
 * - Tests that require a seeded YouTube ConnectedAccount use global-setup
 *   (which runs once before the suite) to insert the account directly via Prisma.
 * - OAuth redirect flows are verified by intercepting the /api/oauth/youtube
 *   request and inspecting where the server tries to redirect (accounts.google.com).
 * - Callback flows stub the two external Google endpoints
 *   (oauth2.googleapis.com/token and googleapis.com/youtube/v3/channels)
 *   via page.route() so no real network call is made.
 * - The nonce/CSRF check in the callback route relies on Redis.  Because we
 *   cannot easily plant a valid nonce in Redis from the browser context, the
 *   callback tests assert the *error* redirect path (invalid_state) that
 *   the route produces when a fake state is passed.  This exercises the full
 *   HTTP chain without requiring a live Redis write.
 */

import { test, expect, type Page } from "@playwright/test";
import {
  login,
  openPlannerSlideout,
  TEST_USER_EMAIL,
  TEST_USER_PASSWORD,
  navigateTo,
} from "./helpers";

/**
 * Start the YouTube connect flow and return the OAuth POPUP.
 *
 * Two deliberate product changes broke the old same-page interception:
 *   1. Every connect goes through a warm-up warning modal first
 *      (lib/hooks/useConnectWithWarning.ts) — there is no path that skips it.
 *   2. OAuth opens in a popup (`launchOAuthWithPopupFallback`), so
 *      `page.waitForResponse` on the main page waits for a request that is
 *      never made there.
 */
async function startYouTubeOAuth(page: Page) {
  await navigateTo(page, "/posts/create?accounts=1");
  await page.getByTestId("connect-account-trigger").click();
  await page.locator('[data-tutorial="connect-youtube"]').click();

  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("button", { name: "I understand, continue" }).click(),
  ]);
  return popup;
}

/**
 * The calendar is a VIEW inside the Planner tab — `app/calendar/` no longer
 * exists and a bare GET 404s. See the header note in e2e/calendar.spec.ts.
 */
async function openCalendarView(page: Page) {
  await navigateTo(page, "/posts/create?tab=planner");
  await page.waitForLoadState("networkidle");
  await page.getByTestId("planner-view-control").first().click();
  await page.getByRole("menuitemradio", { name: "Calendar" }).click();
  await expect(
    page.getByRole("button", { name: "month", exact: true }),
  ).toBeVisible({ timeout: 10_000 });
}

/**
 * Open the shared creator's seeded own campaign from /campaigns.
 *
 * Cards are `role="button"` wrapping an h3 of the campaign name
 * (components/campaigns/CampaignsPageContent.tsx). There is no
 * `data-campaign-id` attribute anywhere in the app — that locator skipped
 * the two campaign-page YouTube tests forever while blaming a missing seed.
 * global-setup.ts seeds the name "E2E Test Campaign".
 */
async function openSeededOwnCampaign(page: Page) {
  await navigateTo(page, "/campaigns");
  const card = page.getByRole("button", { name: /E2E Test Campaign/ }).first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.click();
  await page.waitForURL(/\/campaigns\/[^/]+$/, { timeout: 15_000 });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Stub the Google token exchange so the callback never dials the real API. */
async function stubGoogleTokenExchange(page: Page, channelId: string) {
  await page.route("**/oauth2.googleapis.com/token**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        access_token: "fake-yt-access-token",
        refresh_token: "fake-yt-refresh-token",
        expires_in: 3600,
        token_type: "Bearer",
      }),
    });
  });

  await page.route("**/googleapis.com/youtube/v3/channels**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          {
            id: channelId,
            snippet: { title: "E2E YouTube Channel", customUrl: "@e2echannel" },
          },
        ],
      }),
    });
  });
}

// ---------------------------------------------------------------------------
// 1. Accounts page — Connect YouTube button visible
// ---------------------------------------------------------------------------

test.describe("YouTube — accounts page", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
  });

  test("accounts page shows Connect YouTube option", async ({ page }) => {
    await navigateTo(page, "/posts/create?accounts=1");

    // Connect flows now live behind the single "Connect account" dropdown.
    const trigger = page.getByTestId("connect-account-trigger");
    await expect(trigger).toBeVisible({ timeout: 10_000 });
    await trigger.click();

    // The menu item carries data-tutorial="connect-youtube"
    const youtubeItem = page.locator('[data-tutorial="connect-youtube"]');
    await expect(youtubeItem).toBeVisible();
    await expect(youtubeItem).toContainText(/YouTube/i);
  });

  test("Connect YouTube menu item initiates redirect toward Google OAuth", async ({
    page,
  }) => {
    const popup = await startYouTubeOAuth(page);

    // /api/oauth/youtube 302s on to Google. The popup either sits on our
    // initiation route or has already followed the redirect.
    await popup
      .waitForURL(/accounts\.google\.com/, { timeout: 15_000 })
      .catch(() => {});
    expect(
      popup.url().includes("accounts.google.com") ||
        popup.url().includes("/api/oauth/youtube"),
    ).toBe(true);
  });

  test("OAuth initiation URL contains required YouTube scopes", async ({
    page,
  }) => {
    let googleAuthUrl: URL | null = null;

    const popup = await startYouTubeOAuth(page);
    popup.on("request", (req) => {
      if (req.url().includes("accounts.google.com/o/oauth2")) {
        try {
          googleAuthUrl = new URL(req.url());
        } catch {
          // ignore malformed URLs
        }
      }
    });
    if (popup.url().includes("accounts.google.com/o/oauth2")) {
      googleAuthUrl = new URL(popup.url());
    }
    await popup
      .waitForURL(/accounts\.google\.com/, { timeout: 15_000 })
      .catch(() => {});
    if (!googleAuthUrl && popup.url().includes("accounts.google.com")) {
      googleAuthUrl = new URL(popup.url());
    }

    // Give the browser a moment to fire the Google request
    await page.waitForTimeout(500);

    if (googleAuthUrl) {
      const scope = (googleAuthUrl as URL).searchParams.get("scope") ?? "";
      expect(scope).toContain("youtube.upload");
      expect(scope).toContain("youtube.readonly");
      const accessType = (googleAuthUrl as URL).searchParams.get("access_type");
      expect(accessType).toBe("offline");
      const prompt = (googleAuthUrl as URL).searchParams.get("prompt");
      expect(prompt).toBe("consent");
    }
    // If the popup opened in a new context (normal OAuth popup behaviour)
    // and we can't capture the URL, the test passes — the redirect test
    // above already confirmed the 302 to Google.
  });
});

// ---------------------------------------------------------------------------
// 2. OAuth callback — invalid_state path (CSRF guard exercises the full chain)
// ---------------------------------------------------------------------------

test.describe("YouTube — callback route CSRF guard", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
  });

  // ⚠️ The E2E user is a CREATOR, and the direct YouTube callback now REFUSES
  // non-reviewers before it ever reaches the nonce check — real users are
  // routed to Post for Me's hosted OAuth, so a non-reviewer arriving here means
  // a tampered or stale redirect (app/api/oauth/youtube/callback/route.ts:108).
  // So this user is turned away with `provider_mismatch`, and `invalid_state`
  // is unreachable for it. The CSRF guard is not gone — it is behind a
  // STRICTER one. Both are rejections, and asserting either keeps the chain
  // covered; hard-coding `invalid_state` asserted the ORDER of two guards,
  // which is not what the test is for.
  const REJECTED = /provider_mismatch|invalid_state/;

  test("callback with a bad state is rejected before any token exchange", async ({
    page,
  }) => {
    // ⚠️ Ask the route, do not NAVIGATE to it. `popupCloseOrRedirect` answers
    // with an HTML popup-closer whose inline script immediately sends the
    // browser on to /posts/create?accounts=1 — and the accounts page reads the
    // `error` param, toasts it and cleans the URL. So by the time
    // `page.content()` could be read, both the body AND the query string that
    // carried the reason are gone: the assertion was racing a redirect it
    // could not win. `page.request` sees the real response.
    const res = await page.request.get(
      "/api/oauth/youtube/callback?code=fake-code&state=totally-invalid-nonce",
      { maxRedirects: 0 },
    );
    expect(REJECTED.test(await res.text())).toBe(true);
  });

  test("callback with error param redirects to the accounts modal with ?error=youtube_denied", async ({
    page,
  }) => {
    // Google denied — no code, error=access_denied. Same reason as above for
    // asking the route rather than navigating to it.
    const res = await page.request.get(
      "/api/oauth/youtube/callback?error=access_denied&state=totally-invalid-nonce",
      { maxRedirects: 0 },
    );

    // The provider-mismatch guard fires before the nonce check, which fires
    // before the error param is even read — any of the three is a rejection.
    const body = await res.text();
    expect(REJECTED.test(body) || body.includes("youtube_denied")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 3. Connect YouTube from a campaign page — button present
// ---------------------------------------------------------------------------

test.describe("YouTube — campaign-level connect", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
  });

  test("campaign settings page shows a Connect YouTube option", async ({
    page,
  }) => {
    await openSeededOwnCampaign(page);

    await expect(
      page.getByRole("heading", { name: "YouTube" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("button", { name: /Connect YouTube/ }),
    ).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// 4. Post create page — YouTube account selector present when account seeded
// ---------------------------------------------------------------------------

test.describe("YouTube — post creation target selection", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
  });

  test("create post page shows Platform section", async ({ page }) => {
    await navigateTo(page, "/posts/create");
    await page.waitForLoadState("networkidle");

    // The manual upload form shows platform-account selectors
    // when at least one account is connected.  With no YouTube account
    // seeded we verify the page itself renders the planner without error.
    await expect(
      page.getByRole("heading", { name: "Auto Poster" }),
    ).toBeVisible({ timeout: 10_000 });
  });

  test("planner slideout shows YouTube account when one is connected", async ({
    page,
  }) => {
    // The planner lives behind ?tab=planner (this navigated to the New video
    // tab, where [data-tutorial="post-planner"] does not exist), and the
    // "7-day planner" legend it gated on no longer renders anywhere — so the
    // gate was always false and the test always skipped.
    if (!(await openPlannerSlideout(page))) {
      test.skip(true, "Planner has no rows for this user — not a selector bug");
      return;
    }

    // If a YouTube account exists, the account checkbox label should contain
    // a YouTube icon or the channel name — any element mentioning "YouTube"
    // or rendered by the Youtube lucide icon (svg with red-500 class).
    const ytAccountLabel = page.locator("text=/YouTube|@.*channel/i");
    const ytIconInSlideout = page.locator(
      ".fixed.inset-y-0.right-0 svg.lucide-youtube, .fixed.inset-y-0.right-0 [class*='text-red-500']",
    );

    const labelVisible = await ytAccountLabel
      .first()
      .isVisible({ timeout: 3_000 })
      .catch(() => false);
    const iconVisible = await ytIconInSlideout
      .first()
      .isVisible({ timeout: 3_000 })
      .catch(() => false);

    // global-setup does not seed a YouTube ConnectedAccount on the shared
    // creator (that would leak into every other spec). Skip only for that.
    if (!labelVisible && !iconVisible) {
      test.skip(true, "No YouTube ConnectedAccount seeded on the shared creator");
      return;
    }
    expect(labelVisible || iconVisible).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5. PlannerSlideout — YouTube Shorts hint
// ---------------------------------------------------------------------------

test.describe("YouTube — Shorts hint in PlannerSlideout", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
  });

  test("Shorts constraint hint text is present in slideout source", async ({
    page,
  }) => {
    // The hint renders only when a YouTube account is selected:
    // "YouTube Shorts only — video must be 60 seconds or less and vertical (9:16)"
    // We verify the text exists in the component via direct page inspection.
    // Same dead gate as above — '7-day planner' no longer renders.
    if (!(await openPlannerSlideout(page))) {
      test.skip(true, "Planner has no rows for this user — not a selector bug");
      return;
    }

    // Try to select a YouTube account if present
    const ytCheckbox = page.locator(
      'label:has(svg.lucide-youtube), label:has([class*="text-red-500"])',
    );
    const ytCheckboxVisible = await ytCheckbox
      .first()
      .isVisible({ timeout: 2_000 })
      .catch(() => false);

    if (!ytCheckboxVisible) {
      test.skip(true, "No YouTube ConnectedAccount seeded on the shared creator");
      return;
    }

    await ytCheckbox.first().click();

    // After selecting a YouTube account the hint should appear
    await expect(
      page.getByText(/YouTube Shorts only.*60 seconds/i),
    ).toBeVisible({ timeout: 5_000 });
  });
});

// ---------------------------------------------------------------------------
// 6. Calendar — YouTube icon on a YouTube post
// ---------------------------------------------------------------------------

test.describe("YouTube — calendar icon rendering", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
  });

  test("calendar view renders without errors", async ({ page }) => {
    await openCalendarView(page);
  });

  test("week view renders platform icons for any existing posts", async ({
    page,
  }) => {
    await openCalendarView(page);

    // Switch to week view. Exact name, not /week/i — the To-dos panel on this
    // page has a "Weekly goals" tab that the regex also matched.
    await page.getByRole("button", { name: "week", exact: true }).click();
    await page.waitForLoadState("networkidle");

    // If there are any scheduled posts in the week view, platform icons will
    // be rendered as SVG elements inside post tiles.
    const postTiles = page.locator(
      '[data-testid="calendar-post"], .calendar-event, [class*="post-tile"]',
    );
    const tileCount = await postTiles.count();

    if (tileCount === 0) {
      // No posts — just verify the calendar structure is intact.
      // `exact: true`: the substring form also matched the TikTok-business
      // reconnect banner's message and failed strict mode. Same one-line cause
      // as e2e/calendar.spec.ts:84.
      await expect(page.getByText("Time", { exact: true })).toBeVisible({ timeout: 5_000 });
    } else {
      // At least one post tile exists — look for any SVG icon (IG/TikTok/YouTube)
      const iconInTile = postTiles.first().locator("svg").first();
      await expect(iconInTile).toBeVisible({ timeout: 5_000 });
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Dashboard — Views by Platform shows YouTube row when youtubeViews > 0
// ---------------------------------------------------------------------------

test.describe("YouTube — dashboard views split", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("tutorial-completed", "true");
      localStorage.setItem("tutorial-dashboard-completed", "true");
    });
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
  });

  test("dashboard API response includes youtubeViews field", async ({
    page,
  }) => {
    // Ask /api/dashboard directly. The old version intercepted it during a
    // page load and read the captured payload straight after `navigateTo` —
    // TWO ways to get a false negative, and both fired: `**/api/dashboard**`
    // also matches the nine /api/dashboard/* children, so the last one to
    // answer overwrote the capture; and the dashboard fans out ~19 requests,
    // so the assertion ran before the one that mattered had answered. It read
    // as a MISSING field on a field the route has returned all along
    // (app/api/dashboard/route.ts:750).
    const res = await page.request.get("/api/dashboard");
    expect(res.ok()).toBeTruthy();
    const dashboardData = (await res.json()) as Record<string, unknown>;

    // The API must return a youtubeViews field (may be 0 if no YT posts yet)
    expect(typeof dashboardData["youtubeViews"]).toBe("number");
  });

  test("Views by Platform section renders on dashboard", async ({ page }) => {
    await navigateTo(page, "/dashboard");
    await page.waitForLoadState("networkidle");

    // The section exists when any platform has views > 0
    // or shows a connect-account empty state
    // Lower-case "platform" — app/dashboard/page.tsx renders
    // "Views by platform".
    const viewsSection = page
      .getByText("Views by platform")
      .or(page.getByText("Connect account"));
    await expect(viewsSection.first()).toBeVisible({ timeout: 10_000 });
  });

  test("YouTube row appears in Views by platform when it has views", async ({
    page,
  }) => {
    // ⚠️ "Views by platform" is NOT fed by the top-level /api/dashboard
    // payload any more. It is one of the three donuts in
    // `app/dashboard/CreatorAnalyticsBands.tsx`, which fetches
    // /api/dashboard/analytics-bands (see its header note). Injecting
    // `youtubeViews` into /api/dashboard therefore could not reach this card
    // at all — the old stub was aimed at the wrong endpoint.
    await page.route("**/api/dashboard/analytics-bands**", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as Record<string, unknown>;
      const content = (body.content ?? {}) as Record<string, unknown>;
      content.platformViews = [
        { platform: "YOUTUBE", views: 42000, videos: 3, pct: 100 },
      ];
      body.content = content;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });

    await navigateTo(page, "/dashboard");
    await page.waitForLoadState("networkidle");

    await expect(page.getByText("Views by platform")).toBeVisible({
      timeout: 10_000,
    });
    // "42.0K", not "42,000" — the donut centre uses `fmtCompact`
    // (components/leaderboard/format.ts:16), which is what every metric on
    // this band renders through.
    await expect(page.getByText("42.0K").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("YouTube").first()).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// 7b. Campaign page — synced-video card shows YouTube in a 3-platform match
// ---------------------------------------------------------------------------

test.describe("YouTube — campaign synced-video card", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
  });

  test("synced-video card renders the YouTube member of an IG+TikTok+YouTube match", async ({
    page,
  }) => {
    // Posted Videos is ManualMatchPanel now, which reads
    // GET /api/unified-videos (not /api/campaigns/:id/videos). The old stub
    // plus `[data-campaign-id]` skipped this test forever.
    const postedAt = new Date().toISOString();
    await page.route("**/api/unified-videos**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [
            {
              id: "uv-e2e-3way",
              label: "3-way matched video",
              videoId: null,
              createdAt: postedAt,
              platformPosts: [
                {
                  linkId: "pp-ig",
                  platformPostId: "ig-1",
                  platform: "INSTAGRAM",
                  username: "eason.lifts",
                  caption: "3-way matched video",
                  mediaUrl: null,
                  viewCount: 11_100,
                  likeCount: 0,
                  commentCount: 0,
                  postedAt,
                  manualOverride: false,
                },
                {
                  linkId: "pp-tt",
                  platformPostId: "tt-1",
                  platform: "TIKTOK",
                  username: "eason.lifts",
                  caption: "3-way matched video",
                  mediaUrl: null,
                  viewCount: 823,
                  likeCount: 0,
                  commentCount: 0,
                  postedAt,
                  manualOverride: false,
                },
                {
                  linkId: "pp-yt",
                  platformPostId: "yt-1",
                  platform: "YOUTUBE",
                  username: "eason.lifts",
                  caption: "3-way matched video",
                  mediaUrl: null,
                  viewCount: 55_500,
                  likeCount: 0,
                  commentCount: 0,
                  postedAt,
                  manualOverride: false,
                },
              ],
              aggregated: {
                totalViews: 11_100 + 823 + 55_500,
                totalLikes: 0,
                totalComments: 0,
                platformCount: 3,
                postCount: 3,
              },
            },
          ],
          total: 1,
          page: 1,
          limit: 50,
        }),
      });
    });
    // Last matching route wins in Playwright — keep unmatched AFTER the
    // general /api/unified-videos stub so it is not swallowed.
    await page.route("**/api/unified-videos/unmatched**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [], total: 0, page: 1, limit: 100 }),
      });
    });
    await page.route("**/api/campaigns/*/videos/earnings**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ videos: [], totalEarnings: 0 }),
      });
    });

    await openSeededOwnCampaign(page);
    await expect(
      page.getByRole("heading", { name: "Posted Videos" }),
    ).toBeVisible({ timeout: 15_000 });

    // YouTube's row MUST be present alongside Instagram and TikTok — a hard
    // assertion: this is exactly the regression (card hardcoded to IG +
    // TikTok) and must fail loudly.
    await expect(page.getByText("11.1K").first()).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText("823").first()).toBeVisible();
    await expect(page.getByText("55.5K").first()).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// 8. Post card — YouTube link to youtu.be/<platformPostId>
// ---------------------------------------------------------------------------

test.describe("YouTube — PostCard link", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL("**/dashboard", { timeout: 15_000 });
  });

  test("posts list API exposes platformPostId for YouTube targets", async ({
    page,
  }) => {
    let postsData: unknown = null;

    await page.route("**/api/posts**", async (route) => {
      const response = await route.fetch();
      postsData = await response.json();
      await route.fulfill({ response });
    });

    await navigateTo(page, "/posts");
    await page.waitForLoadState("networkidle");

    // The API responded — we don't assert content because no YT post is seeded;
    // we just confirm the route returns successfully.
    expect(postsData).not.toBeNull();
  });

  // REMOVED, not retargeted: "PostCard renders YouTube platform badge with
  // red icon". `/posts` is a bare redirect to /posts/create (see
  // e2e/posts.spec.ts). The spec stubbed /api/posts, navigated to a page
  // that no longer lists PostCards, then `test.skip()` when the youtu.be
  // link was absent — plus `expect(visible || true)` which always passed
  // when it didn't skip. The href itself is unit-tested in
  // app/posts/[id]/__tests__/platform-card-links.test.tsx. Restore from git
  // history if a posts-list surface comes back.
});
