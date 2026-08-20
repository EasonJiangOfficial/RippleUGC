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
    // Dev-server streaming can leave a second, hidden copy of the tree mid-
    // hydration, which makes the .dl-root locator ambiguous. Settle first.
    await page.waitForLoadState('networkidle');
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

  /**
   * The other half of the same printed sentence: "On a phone this table
   * scrolls sideways inside its own frame; the page never does."
   *
   * Only the second clause is proven above, and the two halves fail in
   * OPPOSITE directions — the way to make the page stop scrolling sideways is
   * to let the table squash, which satisfies the check above and deletes the
   * feature the sentence promises. Six columns crushed into 375px is exactly
   * the outcome section 06 exists to argue against.
   *
   * jsdom cannot answer it. `design-language-planner-table.test.tsx` reads
   * `overflow-x: auto` and `min-width: 720px` out of the sheet as text, which
   * a `min-width: 100%` on an ancestor, a `flex` context that refuses to
   * overflow, or an `overflow: hidden` further up all defeat while leaving
   * both declarations exactly where the guard looks for them. Only a real
   * browser lays it out — so scroll it, and require the last column to arrive.
   */
  test('the planner table really scrolls sideways inside its own frame on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(PAGE);
    // Same settle as the sibling tests above: dev-server streaming can leave a
    // second, hidden copy of the tree mid-hydration, which makes .dl-tablewrap
    // resolve to two elements — one of them not yet visible.
    await page.waitForLoadState('networkidle');

    const frame = page.locator('.dl-tablewrap');
    await expect(frame).toBeVisible();
    // Bring the timetable up the page first, so the only thing left keeping a
    // column out of the viewport is the sideways travel this test is about.
    await frame.scrollIntoViewIfNeeded();

    // The frame itself fits the phone — it is the CONTENT that overflows.
    const box = await frame.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(375);

    const overflow = await frame.evaluate((el) => ({
      travel: el.scrollWidth - el.clientWidth,
      overflowX: getComputedStyle(el).overflowX,
    }));
    expect(overflow.overflowX).toMatch(/auto|scroll/);
    expect(overflow.travel).toBeGreaterThan(100);

    // The Status column is the far edge of the timetable. Out of reach at
    // rest, reachable by scrolling the frame — that is the whole promise.
    const status = page.getByRole('columnheader', { name: 'Status' });
    await expect(status).not.toBeInViewport();
    await frame.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    await expect(status).toBeInViewport();

    // And scrolling it still did not move the page.
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
  });
});

/**
 * The two promises on this page that ONLY a real browser can keep.
 *
 * Both are written on the page as fact, and both are enforced today by
 * reading the stylesheet's text — `design-language-reduced-motion.test.ts`
 * greps for the cancelling rules, and the focus ring is only ever asserted
 * as a `:focus-visible` selector that exists. jsdom cannot evaluate a media
 * query and does not implement `:focus-visible`, so in both cases the guard
 * proves the rule was WRITTEN, never that it APPLIES. A rule that loses to
 * specificity, sits behind a typo'd media feature, or is overridden by a
 * later inline style passes every one of those checks and does nothing.
 */
test.describe('design-language harness page — rules that only apply in a browser', () => {
  test('prefers-reduced-motion really stops the motion, not just declares it', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(PAGE);

    // Fail-closed: if the emulation ever stops taking, every check below
    // would pass against a page that animates exactly as before.
    expect(
      await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches),
    ).toBe(true);

    // Precondition: the moving parts are on the page at all.
    const echo = page.locator('.dl-echo').first();
    const btn = page.locator('.dl-btn').first();
    await expect(echo).toBeAttached();
    await expect(btn).toBeAttached();

    // The card beside it prints "0ms — prefers-reduced-motion". Hold it to that.
    // The echo only animates ON HOVER, so it must be hovered — reading it at
    // rest returns "none" whatever the media query says, and proves nothing.
    await btn.hover();
    expect(await echo.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
    for (const sel of ['.dl-btn', '.dl-switch', '.dl-checkbox', '.dl-input', '.dl-select']) {
      const durations = await page
        .locator(sel)
        .first()
        .evaluate((el) => getComputedStyle(el).transitionDuration);
      expect({ sel, durations }).toEqual({ sel, durations: expect.stringMatching(/^0s(, 0s)*$/) });
    }
  });
});

test.describe('design-language harness page — focus is visible to a keyboard', () => {
  test('the Day/Night buttons take the 2px Klein ring when tabbed to', async ({ page }) => {
    await page.goto(PAGE);

    const night = page.getByRole('button', { name: 'Night' });
    // Keyboard focus, not a click — `:focus-visible` deliberately ignores the mouse.
    await night.focus();
    await expect(night).toBeFocused();

    const ring = await night.evaluate((el) => {
      const s = getComputedStyle(el);
      return { width: s.outlineWidth, style: s.outlineStyle, color: s.outlineColor };
    });
    expect(ring.style).toBe('solid');
    expect(parseFloat(ring.width)).toBeGreaterThanOrEqual(2);
    // Klein on Day: #002FA7.
    expect(ring.color).toBe('rgb(0, 47, 167)');
  });

  /**
   * The same ring, on the one ground where Klein cannot be seen.
   *
   * The section-08 empty state puts the page's single most important CTA on
   * the near-black display panel (--dl-loud #0C1428). Day's --dl-focus is
   * Klein #002FA7, which is 1.71:1 there — a ring that is drawn, reported by
   * getComputedStyle, and invisible. `outline-offset: 2px` puts it OUTSIDE
   * the button, so the inline borderColor that rescues the button's own edge
   * cannot rescue the ring beside it.
   *
   * `.dl-scope` re-points --dl-focus for its own ground. Whether that
   * re-point actually WINS is a cascade question, and a cascade question is
   * exactly what jsdom cannot answer: the sibling unit guard resolves the
   * cascade by hand, this one asks the browser.
   */
  test('the empty-state CTA keeps a visible ring on the near-black display panel', async ({ page }) => {
    for (const theme of ['light', 'dark'] as const) {
      await page.goto(`${PAGE}?theme=${theme}`);

      const cta = page.locator('.dl-scope .dl-btn-primary').first();
      await expect(cta).toBeVisible();
      await cta.focus();
      await expect(cta).toBeFocused();

      const measured = await cta.evaluate((el) => {
        const s = getComputedStyle(el);
        // The ring sits 2px outside the button, so it is read against the
        // panel behind it — not against the button's own Klein fill.
        const panel = el.closest('.dl-scope') as HTMLElement;
        return {
          width: s.outlineWidth,
          style: s.outlineStyle,
          ring: s.outlineColor,
          ground: getComputedStyle(panel).backgroundColor,
        };
      });

      const rgb = (v: string) => {
        const m = /rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(v);
        if (!m) throw new Error(`unreadable colour: ${v}`);
        return [Number(m[1]), Number(m[2]), Number(m[3])];
      };
      const luminance = (c: number[]) =>
        [0.2126, 0.7152, 0.0722].reduce((acc, k, i) => {
          const s = c[i] / 255;
          return acc + k * (s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4));
        }, 0);
      const la = luminance(rgb(measured.ring));
      const lb = luminance(rgb(measured.ground));
      const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);

      expect({ theme, style: measured.style }).toEqual({ theme, style: 'solid' });
      expect(parseFloat(measured.width)).toBeGreaterThanOrEqual(2);
      // WCAG 1.4.11 — a focus indicator is a non-text UI component.
      expect({ theme, visible: ratio >= 3, ratio: Number(ratio.toFixed(2)) }).toEqual({
        theme,
        visible: true,
        ratio: Number(ratio.toFixed(2)),
      });
    }
  });
});

/**
 * The positive control the reduced-motion guard above is missing.
 *
 * "prefers-reduced-motion really stops the motion" asserts `animationName ===
 * 'none'` on a hovered `.dl-echo`. That is exactly what a BROKEN echo also
 * reports: rename `@keyframes dl-echo`, drop the `.dl-btn:hover .dl-echo`
 * selector, or let a later rule win, and the reduced-motion test still passes
 * — against a page where the echo never plays for ANYONE. Every guard on this
 * page then agrees the motion rule is honoured, because the only way any of
 * them can fail is if something moves.
 *
 * jsdom cannot close it: design-language-timings.test.tsx greps the 600ms out
 * of the stylesheet text, which says the rule was WRITTEN, never that it wins
 * the cascade and fires. Asking the browser is the only way to tell a page
 * that respects reduced motion from a page with no motion left in it.
 */
test.describe('design-language harness page — the motion the page promises really plays', () => {
  test('the echo really plays on hover, at the 600ms the timings card prints', async ({ page }) => {
    // No reduced-motion emulation: this is the state the sibling test negates.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(PAGE);
    // Dev-server streaming can leave a second, hidden copy of the tree mid-
    // hydration; hover the page only once it has settled.
    await page.waitForLoadState('networkidle');

    const btn = page.locator('.dl-btn-primary').filter({ hasText: 'Hover me' });
    const echo = btn.locator('.dl-echo');
    await expect(echo).toBeAttached();

    // At rest there is nothing to see — the echo is a one-shot on intent.
    expect(await echo.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');

    await btn.hover();
    const running = await echo.evaluate((el) => {
      const s = getComputedStyle(el);
      return { name: s.animationName, duration: s.animationDuration, count: s.animationIterationCount };
    });
    expect(running.name).not.toBe('none');
    // The card beside it prints "600ms, one square wavefront, then still".
    expect(running.duration).toBe('0.6s');
    expect(running.count).toBe('1');

    // The keyframes have to exist, or the named animation paints nothing.
    const frames = await page.evaluate((name) => {
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRule[];
        try {
          rules = Array.from(sheet.cssRules);
        } catch {
          continue; // cross-origin sheet — not ours
        }
        for (const r of rules) {
          if (r instanceof CSSKeyframesRule && r.name === name) return r.cssRules.length;
        }
      }
      return 0;
    }, running.name);
    expect(frames).toBeGreaterThanOrEqual(2);
  });
});

/**
 * Section 06 prints "Row 3 is selected: Klein at 8% with a 2px Klein edge —
 * the only color spent on 147 rows."
 *
 * `design-language-selected-row.test.tsx` holds the markup to that sentence:
 * exactly one row carries `.dl-row-sel`, and it is the row the caption names.
 * What jsdom cannot answer is whether that class PAINTS. The two rules that
 * implement it live in the injected sheet:
 *
 *   .dl-table tbody tr.dl-row-sel { background: var(--dl-sel); box-shadow: inset 2px 0 0 var(--dl-accent); }
 *   .dl-root.dark .dl-table tbody tr.dl-row-sel { box-shadow: inset 2px 0 0 var(--dl-link); }
 *
 * and every way they can fail is a cascade question. `--dl-sel` unset resolves
 * to nothing and the row paints like its neighbours. A `background` on
 * `.dl-table tbody tr` written later wins on source order at equal
 * specificity. In the dark, the Day rule's `--dl-accent` (#002FA7) on the
 * night-raised ground is a 2px edge nobody can see — which is exactly why the
 * second rule exists, and exactly the sort of rule a refactor drops. All three
 * leave the class, the markup and the sheet text intact, so every jsdom guard
 * on this page stays green over a timetable with no selection visible on it.
 *
 * So ask the browser: is the marked row the ONE row that looks different.
 */
test.describe('design-language harness page — the selection is visible, not just classed', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`${theme}: the marked planner row is the only row that paints differently`, async ({ page }) => {
      await page.goto(`${PAGE}?theme=${theme}`);
      await page.waitForLoadState('networkidle');

      const rows = page.locator('table.dl-table tbody tr');
      await expect(rows.first()).toBeVisible();

      const painted = await rows.evaluateAll((els) =>
        els.map((el, i) => {
          const s = getComputedStyle(el);
          return {
            row: i + 1,
            marked: el.classList.contains('dl-row-sel'),
            background: s.backgroundColor,
            shadow: s.boxShadow,
          };
        }),
      );

      // Precondition: the table is really laid out, and exactly one row is marked.
      expect(painted.length).toBeGreaterThanOrEqual(8);
      const marked = painted.filter((r) => r.marked);
      expect(marked).toHaveLength(1);

      const others = painted.filter((r) => !r.marked);

      // 1. The selection fill is real — a transparent `--dl-sel` would leave
      //    the row reading exactly like the nine rows around it.
      expect(marked[0].background).not.toBe(others[0].background);
      // 2. ...and no unmarked row shares it, which is "the only color spent".
      expect(others.map((r) => r.background).filter((b) => b === marked[0].background)).toEqual([]);

      // 3. The 2px edge the caption promises, as an INSET shadow (section 10
      //    kills offset plates), and painted in a colour — not `none`.
      expect(marked[0].shadow).toMatch(/inset/);
      expect(marked[0].shadow).toMatch(/2px/);
      expect(others.map((r) => r.shadow).filter((s) => s !== 'none')).toEqual([]);

      // 4. That edge has to be SEEABLE on the ground it sits on: WCAG 1.4.11
      //    non-text contrast, which is the whole reason the dark theme
      //    re-points it away from the Day fill.
      const rgb = (v: string) => {
        const m = /rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(v);
        if (!m) throw new Error(`unreadable colour: ${v}`);
        return [Number(m[1]), Number(m[2]), Number(m[3])];
      };
      const luminance = (c: number[]) =>
        [0.2126, 0.7152, 0.0722].reduce((acc, k, i) => {
          const s = c[i] / 255;
          return acc + k * (s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4));
        }, 0);

      const ground = await page
        .locator('table.dl-table')
        .evaluate((el) => getComputedStyle(el.closest('.dl-tablewrap') ?? el).backgroundColor);
      const la = luminance(rgb(marked[0].shadow));
      const lb = luminance(rgb(ground));
      const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      expect({ theme, visible: ratio >= 3, ratio: Number(ratio.toFixed(2)) }).toEqual({
        theme,
        visible: true,
        ratio: Number(ratio.toFixed(2)),
      });
    });
  }
});
