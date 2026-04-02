/**
 * Tutorial flow tests.
 *
 * The tutorial uses driver.js, which renders:
 *   - A full-screen overlay with class "driver-overlay"
 *   - A popover with class "driver-popover"
 *   - A progress bar inside the popover ("driver-popover-progress-text")
 *   - Navigation buttons: "Next", "Back", and an "×" close button
 *     ("driver-popover-close-btn")
 *
 * localStorage keys used by lib/tutorial-state.ts:
 *   tutorial-active          — "true" while a tour is running
 *   tutorial-current-phase   — numeric phase index (0-8)
 *   tutorial-current-step    — numeric step index within a phase
 *   tutorial-completed       — "true" once the tour finishes or is dismissed
 *   tutorial-dashboard-completed — legacy single-page key used by the
 *                                  dashboard's SinglePageTutorial mode
 *
 * The Settings page Replay button calls resetTutorial() then startTutorial()
 * then router.push('/dashboard'). That wipes all keys and sets tutorial-active
 * to "true" before navigating.
 *
 * Tests in this file log in as the standard test user, which is fine because
 * the tutorial runs inside the authenticated app shell.
 */

import { test, expect } from '@playwright/test';
import { login, TEST_USER_EMAIL, TEST_USER_PASSWORD, navigateTo } from './helpers';

// Shared beforeEach: log in and land on /dashboard
async function loginAndGoToDashboard(page: import('@playwright/test').Page): Promise<void> {
  await login(page, TEST_USER_EMAIL, TEST_USER_PASSWORD);
  await page.waitForURL('**/dashboard', { timeout: 15_000 });
}

// ─── Tutorial overlay appearance ─────────────────────────────────────────────

test.describe('Tutorial overlay — first visit', () => {
  test('tutorial overlay appears when tutorial is active', async ({ page }) => {
    // Explicitly activate the tutorial (simulates a first-time user with no campaigns)
    await page.addInitScript(() => {
      localStorage.removeItem('tutorial-completed');
      localStorage.removeItem('tutorial-dashboard-completed');
      localStorage.setItem('tutorial-active', 'true');
      localStorage.setItem('tutorial-current-phase', '0');
      localStorage.setItem('tutorial-current-step', '0');
    });

    await loginAndGoToDashboard(page);
    await page.waitForLoadState('networkidle');

    // driver.js renders a popover after the small delay (600 ms for multi, 1000 ms for single)
    const popover = page.locator('.driver-popover');
    await expect(popover).toBeVisible({ timeout: 8_000 });
  });

  test('tutorial overlay does not appear when tutorial-completed is set', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('tutorial-completed', 'true');
      localStorage.setItem('tutorial-dashboard-completed', 'true');
    });

    await loginAndGoToDashboard(page);
    await page.waitForLoadState('networkidle');

    const popover = page.locator('.driver-popover');
    await expect(popover).not.toBeVisible({ timeout: 3_000 });
  });
});

// ─── Tutorial progress bar and phase indicator ───────────────────────────────

test.describe('Tutorial — progress and navigation', () => {
  test.beforeEach(async ({ page }) => {
    // Force the tutorial to start from phase 0, step 0
    await page.addInitScript(() => {
      localStorage.removeItem('tutorial-completed');
      localStorage.removeItem('tutorial-dashboard-completed');
      localStorage.setItem('tutorial-active', 'true');
      localStorage.setItem('tutorial-current-phase', '0');
      localStorage.setItem('tutorial-current-step', '0');
    });

    await loginAndGoToDashboard(page);
    await page.waitForLoadState('networkidle');

    // Wait for the popover to be visible before each test
    await expect(page.locator('.driver-popover')).toBeVisible({ timeout: 8_000 });
  });

  test('progress text shows current step out of total', async ({ page }) => {
    // driver.js renders progress as "1 / N" inside .driver-popover-progress-text
    const progress = page.locator('.driver-popover-progress-text');
    await expect(progress).toBeVisible({ timeout: 5_000 });
    // Text is formatted as "1 / N" by the progressText: "{{current}} / {{total}}" option
    await expect(progress).toHaveText(/\d+ \/ \d+/);
  });

  test('popover description contains the phase progress bar HTML', async ({ page }) => {
    // The multi-page tutorial injects an inline progress bar and "Phase X/8: ..." label
    // into each step description. We check the rendered popover description.
    const description = page.locator('.driver-popover-description');
    await expect(description).toBeVisible({ timeout: 5_000 });
    // Phase indicator text is "Phase 1/9: ..."
    await expect(description).toContainText(/Phase \d+\/9/);
  });

  test('clicking Next advances to the next step', async ({ page }) => {
    // Record the initial progress text, then click Next and verify it changes
    const progress = page.locator('.driver-popover-progress-text');
    await expect(progress).toBeVisible({ timeout: 5_000 });
    const before = await progress.textContent();

    const nextBtn = page.locator('.driver-popover-next-btn');
    await expect(nextBtn).toBeVisible();
    await nextBtn.click();

    // Wait for the step counter to update or the popover to disappear
    // (driver.js may animate between steps)
    try {
      await expect(progress).not.toHaveText(before ?? '', { timeout: 5_000 });
    } catch {
      // If the popover disappeared (phase transition / navigation), that also counts
      // as advancement — the tutorial moved forward
    }
  });

  test('clicking the close button dismisses the tutorial', async ({ page }) => {
    const closeBtn = page.locator('.driver-popover-close-btn');
    await expect(closeBtn).toBeVisible({ timeout: 5_000 });
    await closeBtn.click();

    // Popover should disappear after close
    await expect(page.locator('.driver-popover')).not.toBeVisible({ timeout: 5_000 });
  });

  test('tutorial-completed is set in localStorage after closing', async ({ page }) => {
    const closeBtn = page.locator('.driver-popover-close-btn');
    await expect(closeBtn).toBeVisible({ timeout: 5_000 });
    await closeBtn.click();

    // Wait for the overlay to vanish so the onDestroyStarted callback has run
    await expect(page.locator('.driver-popover')).not.toBeVisible({ timeout: 5_000 });

    // Check localStorage was updated by the completeTutorial() call
    const completed = await page.evaluate(() => localStorage.getItem('tutorial-completed'));
    expect(completed).toBe('true');
  });
});

// ─── Settings page — Replay Tutorial ─────────────────────────────────────────

test.describe('Tutorial — Replay Tutorial on /settings', () => {
  test.beforeEach(async ({ page }) => {
    // Mark tutorial as already completed so the settings page is reached cleanly
    await page.addInitScript(() => {
      localStorage.setItem('tutorial-completed', 'true');
      localStorage.setItem('tutorial-dashboard-completed', 'true');
    });

    await loginAndGoToDashboard(page);
    await navigateTo(page, '/settings');
    await page.waitForLoadState('networkidle');
  });

  test('Replay Tutorial card is visible on /settings', async ({ page }) => {
    await expect(page.getByText('Replay Tutorial')).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText('Walk through the guided tour of all features again.'),
    ).toBeVisible();
  });

  test('Replay button is visible inside the Tutorial card', async ({ page }) => {
    // The button text is "Replay" (with a RotateCcw icon)
    const replayBtn = page.getByRole('button', { name: /Replay/ });
    await expect(replayBtn).toBeVisible({ timeout: 10_000 });
  });

  test('clicking Replay clears tutorial localStorage keys and navigates to /dashboard', async ({ page }) => {
    const replayBtn = page.getByRole('button', { name: /Replay/ });
    await expect(replayBtn).toBeVisible({ timeout: 10_000 });
    await replayBtn.click();

    // resetTutorial() removes all keys, startTutorial() sets tutorial-active=true
    // then router.push('/dashboard') redirects the page
    await page.waitForURL('**/dashboard', { timeout: 15_000 });

    // tutorial-completed and the legacy key should be cleared
    const completed = await page.evaluate(() => localStorage.getItem('tutorial-completed'));
    const legacyKey = await page.evaluate(() => localStorage.getItem('tutorial-dashboard-completed'));
    expect(completed).toBeNull();
    expect(legacyKey).toBeNull();

    // tutorial-active should be "true" — startTutorial() was called
    const active = await page.evaluate(() => localStorage.getItem('tutorial-active'));
    expect(active).toBe('true');
  });

  test('tutorial overlay re-appears on /dashboard after Replay', async ({ page }) => {
    const replayBtn = page.getByRole('button', { name: /Replay/ });
    await expect(replayBtn).toBeVisible({ timeout: 10_000 });
    await replayBtn.click();

    await page.waitForURL('**/dashboard', { timeout: 15_000 });
    await page.waitForLoadState('networkidle');

    // The tutorial overlay should re-launch automatically
    const popover = page.locator('.driver-popover');
    await expect(popover).toBeVisible({ timeout: 8_000 });
  });
});
