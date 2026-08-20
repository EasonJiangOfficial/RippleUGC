import { test, expect } from '@playwright/test';

/**
 * Ripple V2 living design-language page (harness surface, no auth).
 *
 * Everything else that guards this page is jsdom: it renders the component in
 * a fake DOM and reads attributes. Four things only a real browser can answer,
 * and all four are how a reviewer meets the page:
 *
 *  1. It is reachable from the harness index — that index is where every hand
 *     review and every capture pass starts.
 *  2. `?theme=dark` is honoured by the SERVER render, so the page does not
 *     flash Day before hydrating into Night.
 *  3. The Day/Night toggle really repaints — jsdom can assert the class
 *     changes, but not that the ground colour follows it.
 *  4. It renders clean: no uncaught page error, and no sideways scroll on a
 *     phone, on a page whose own copy promises "the page never does".
 *
 * The suite's global setup refuses a non-local DATABASE_URL, so this runs
 * wherever the rest of e2e/ runs.
 */

const PAGE = '/review/harness/design-language';

test.describe('design-language harness page', () => {
  test('is reachable from the harness index', async ({ page }) => {
    await page.goto('/review/harness');
    const link = page.getByRole('link', { name: /Ripple V2 — living design-language page/ });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${PAGE}$`));
    await expect(page.getByRole('heading', { name: /Signal\. Grid\./ })).toBeVisible();
  });

  test('?theme=dark opens on Night in the server HTML, with no Day flash', async ({ page }) => {
    // Read the first byte of HTML, before any script runs.
    const res = await page.request.get(`${PAGE}?theme=dark`);
    expect(res.status()).toBe(200);
    expect(await res.text()).toContain('dl-root dark');

    await page.goto(`${PAGE}?theme=dark`);
    await expect(page.locator('.dl-root')).toHaveClass(/\bdark\b/);
    await expect(page.getByRole('button', { name: 'Night' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the Day/Night toggle repaints the page, not just the markup', async ({ page }) => {
    await page.goto(PAGE);
    const root = page.locator('.dl-root');
    const ground = () => root.evaluate((el) => getComputedStyle(el).backgroundColor);

    const day = await ground();
    await page.getByRole('button', { name: 'Night' }).click();
    await expect(root).toHaveClass(/\bdark\b/);
    const night = await ground();
    expect(night).not.toBe(day);

    await page.getByRole('button', { name: 'Day' }).click();
    await expect(root).not.toHaveClass(/\bdark\b/);
    expect(await ground()).toBe(day);
  });

  test('renders clean, and never scrolls the page sideways on a phone', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(PAGE);
    await page.waitForLoadState('networkidle');

    // The planner table scrolls inside its own frame; the page does not.
    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 2);
    expect(errors).toEqual([]);
  });
});
