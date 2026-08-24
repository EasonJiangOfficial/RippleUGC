import { test, expect } from '@playwright/test';
import {
  login,
  openPlannerSlideout,
  TEST_USER_EMAIL,
  TEST_USER_PASSWORD,
  navigateTo,
} from './helpers';

/**
 * The Auto Poster redesign renamed nothing (D4 — the page is still "Auto
 * Poster") but reshaped everything around it: THREE tabs, `New video` default,
 * the planner behind `?tab=planner`, and no subtitle. These specs were already
 * stale before the redesign (they asserted a "Post Planner" heading that had
 * been renamed); they are updated here rather than dropped.
 */
const PLANNER_URL = '/posts/create?tab=planner';

test.describe('Auto Poster (/posts/create)', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
  });

  test('page header shows "Auto Poster" and NO subtitle', async ({ page }) => {
    await navigateTo(page, '/posts/create');

    await expect(
      page.getByRole('heading', { name: 'Auto Poster' }),
    ).toBeVisible({ timeout: 10_000 });

    // The subtitle was removed — "auto poster is pretty self-explanatory".
    await expect(
      page.getByText('Plan your content calendar and schedule videos across platforms.'),
    ).toHaveCount(0);
  });

  test('opens on the New video tab, with three tabs', async ({ page }) => {
    await navigateTo(page, '/posts/create');
    // THREE since 2026-08-02 — owner: "add campaigns tab back". See the
    // AutoPosterTab comment at app/posts/create/page.tsx:136. Calendar is
    // still not a tab; it is a view inside Planner.
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(3);
    await expect(page.getByRole('tab', { name: 'Planner' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'UGC Deals' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'New video' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('planner section renders with day rows or empty state', async ({ page }) => {
    await navigateTo(page, PLANNER_URL);
    await page.waitForLoadState('networkidle');

    // The PostPlanner component is wrapped in [data-tutorial="post-planner"]
    const plannerContainer = page.locator('[data-tutorial="post-planner"]');
    await expect(plannerContainer).toBeVisible({ timeout: 10_000 });

    // The day-row planner is now a grouped TABLE (PostPlannerTable): rows sit
    // under group headers such as "UP NEXT". The old "Today" label went with
    // the day rows. Either the table has rows, or the no-targets empty state
    // is showing.
    const groupHeader = plannerContainer.getByText('UP NEXT');
    const emptyState = plannerContainer.getByText('No UGC deals with daily video targets.');

    const hasRows = await groupHeader.first().isVisible();
    const hasEmpty = await emptyState.isVisible();

    expect(hasRows || hasEmpty).toBe(true);
  });

  test('clicking a planner row opens the slideout panel', async ({ page }) => {
    if (!(await openPlannerSlideout(page))) {
      test.skip(true, "Planner has no rows for this user — not a selector bug");
      return;
    }

    // Title is "Post Details" for an EXISTING planner row and "New Post" only
    // for a brand-new one (components/posts/PlannerSlideout.tsx:4967). The old
    // assertion hard-coded "New Post" and clicked whatever button came first
    // in the container — which is now the Group & Sort menu, not a post.
    await expect(page.getByText('Post Details')).toBeVisible({ timeout: 5_000 });
  });

  test('slideout panel has script textarea, schedule input, and submit button', async ({
    page,
  }) => {
    // ⚠️ The gate this replaces looked for a '7-day planner' legend that no
    // longer renders anywhere, so it was ALWAYS false and this test had been
    // silently skipping — reported as "skipped", never as "broken".
    // `openPlannerSlideout` returns false only when the planner genuinely has
    // no rows, which is a real reason to skip.
    if (!(await openPlannerSlideout(page))) {
      test.skip(true, "Planner has no rows for this user — not a selector bug");
      return;
    }

    // Script / Caption textarea
    await expect(
      page.getByPlaceholder('Write an engaging caption...'),
    ).toBeVisible();

    // Schedule control. NOT `input[type="datetime-local"]` any more: every
    // native date/time input in the app was retired (PR #1466) in favour of
    // `components/ui/DateTimePicker`, which renders a button opening a
    // calendar popover. `__tests__/no-native-date-inputs.guard.test.ts` keeps
    // it that way, so asserting the native input would demand a control the
    // codebase deliberately no longer has.
    //
    // `aria-haspopup="dialog"` is what the trigger IS, not what it says — the
    // same selector rule as e2e/helpers.ts#login.
    await expect(
      page.locator('button[aria-haspopup="dialog"]').first(),
    ).toBeVisible();

    // Submit button — "Schedule Post"
    await expect(
      page.getByRole('button', { name: 'Schedule Post' }),
    ).toBeVisible();
  });

  test('slideout closes via the X button', async ({ page }) => {
    if (!(await openPlannerSlideout(page))) {
      test.skip(true, "Planner has no rows for this user — not a selector bug");
      return;
    }

    // Click the X close button in the panel header
    // SlideoutPanel renders a button containing the X icon — it is the only
    // button in the panel header area
    const closeButton = page
      .locator('.fixed.inset-y-0.right-0')
      .getByRole('button')
      .first();
    await closeButton.click();

    // Panel gone. Assert on the caption field rather than the panel title:
    // the title is "Post Details" for an existing row, "New Post" only for a
    // new one, and the caption field belongs to the slideout either way.
    await expect(
      page.getByPlaceholder('Write an engaging caption...'),
    ).not.toBeVisible({ timeout: 5_000 });
  });

  test('slideout closes via backdrop click', async ({ page }) => {
    if (!(await openPlannerSlideout(page))) {
      test.skip(true, "Planner has no rows for this user — not a selector bug");
      return;
    }

    // Click on the dark backdrop (fixed inset-0 bg-black/40 element)
    // It sits at z-50 behind the panel, occupying the left portion of screen
    await page.mouse.click(100, 300);

    await expect(
      page.getByPlaceholder('Write an engaging caption...'),
    ).not.toBeVisible({ timeout: 5_000 });
  });

  // REMOVED, not retargeted: '"Manual Upload" divider is visible' and
  // '"Batch Upload from Drive Folder" button is visible'.
  //
  // Neither string exists anywhere under app/ or components/ any more. These
  // are not assertions that drifted onto new copy — the standalone manual
  // upload block they guarded is gone from this surface, and its job moved
  // into the slideout (file/Drive upload, covered by e2e/posts.spec.ts
  // 'upload mode toggles between File and Drive'). There is nothing on the
  // Planner tab left for them to point at, so pointing them somewhere would
  // be inventing coverage rather than keeping it.
});
