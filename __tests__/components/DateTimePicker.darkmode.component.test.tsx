// @vitest-environment jsdom
/**
 * DateTimePicker — the popover takes EVERY colour from a token.
 *
 * ═══ THE BUG, TWICE ════════════════════════════════════════════════════════
 * First report: the portaled popover did not follow the app's theme at all —
 * `theme` defaulted to a static "dark", so light mode got a dark popover. That
 * was fixed by reading `useTheme()` and branching on `isLight` in ~30 places.
 *
 * Second report (owner, 2026-08-23): *"the calendar componet dark mode doesnt
 * match the rest of the app dark mode, the background color looks different"*.
 * The branch was there, but the value it picked was `bg-gray-900/95` —
 * rgb(17,24,39), Tailwind's blue-tinted grey — against an app canvas of
 * rgb(8,9,10) and a raised surface of #161718. The theme branch was never the
 * fix, only a way to keep two hardcoded palettes in step, and the dark half
 * had drifted off the ladder.
 *
 * ═══ WHY THIS TEST NO LONGER NAMES A COLOUR ════════════════════════════════
 * The old version asserted `bg-gray-900/95` in dark and `bg-white/95` in light
 * — it pinned the very hardcoding that caused the second bug, and it would
 * have gone green all the way through it. It is REPLACED, not extended.
 *
 * The picker now has no `isLight` branch and no `theme` prop: the popover is
 * portaled to `document.body`, which is inside `<html>`, so it inherits the
 * theme's custom properties exactly like every in-tree surface. One class list
 * serves both themes and neither can drift from the other.
 *
 * So the property under test is structural: no rendered class inside the
 * popover may carry a literal palette colour. That fails on any re-hardcoding,
 * in either theme, whatever the value.
 */

import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { DateTimePicker } from '@/components/ui/DateTimePicker';
import { ThemeProvider } from '@/lib/theme-context';
import { ToastProvider } from '@/lib/toast-context';

function renderPicker(theme: 'dark' | 'light') {
  window.localStorage.setItem('theme', theme);
  return render(
    <ThemeProvider>
      <ToastProvider>
        <DateTimePicker value="2026-06-08T14:30" onChange={() => {}} />
      </ToastProvider>
    </ThemeProvider>,
  );
}

function getPopoverWrapper(): HTMLElement {
  const wrapper = document.querySelector('.fixed.z-\\[9999\\]') as HTMLElement | null;
  expect(wrapper).not.toBeNull();
  return wrapper!;
}

function getPopoverSurface(): HTMLElement {
  const wrapper = getPopoverWrapper();
  const surface = wrapper!.querySelector('.rounded-2xl') as HTMLElement | null;
  expect(surface).not.toBeNull();
  return surface!;
}

/**
 * A literal palette colour in a utility class. Deliberately does NOT match
 * `bg-[var(--x)]`, `text-[color-mix(...)]`, or the layout/opacity utilities.
 */
const HARDCODED_COLOUR =
  /(^|:)(bg|text|border|from|via|to|shadow|ring|fill|stroke|divide|placeholder|decoration|outline|accent|caret)-(white|black|slate|gray|grey|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(\b|\/|-)/;

function hardcodedClassesIn(root: HTMLElement): string[] {
  const bad: string[] = [];
  const walk = (el: Element) => {
    for (const c of Array.from(el.classList)) {
      if (HARDCODED_COLOUR.test(c)) bad.push(`${el.tagName.toLowerCase()}: ${c}`);
    }
    for (const child of Array.from(el.children)) walk(child);
  };
  walk(root);
  return bad;
}

describe('<DateTimePicker /> — every popover colour comes from a token', () => {
  for (const theme of ['dark', 'light'] as const) {
    it(`${theme}: the calendar view carries no hardcoded palette colour`, () => {
      renderPicker(theme);
      fireEvent.click(screen.getByRole('button'));
      const surface = getPopoverSurface();
      expect(hardcodedClassesIn(surface)).toEqual([]);
    });

    it(`${theme}: the time view — tabs, inputs, AM/PM — carries none either`, async () => {
      renderPicker(theme);
      fireEvent.click(screen.getByRole('button'));
      const surface = getPopoverSurface();
      fireEvent.click(within(surface).getByRole('button', { name: 'Time' }));
      await within(surface).findAllByRole('textbox');
      expect(hardcodedClassesIn(surface)).toEqual([]);
    });
  }

  it('the popover surface sits on the raised rung of the surface ladder', () => {
    renderPicker('dark');
    fireEvent.click(screen.getByRole('button'));
    const surface = getPopoverSurface();
    // ⛳ `--surface-secondary` is the app's own raised-panel token (#161718 dark,
    // #ffffff light) — the SAME rung the planner's own panels use. Naming the
    // token rather than a colour is the point: whatever the theme sets it to,
    // the popover and the app move together.
    expect(surface.className).toContain('bg-[var(--surface-secondary)]');
    expect(surface.className).toContain('border-[var(--border-hairline)]');
  });

  it('one class list serves both themes — the markup does not branch', () => {
    renderPicker('dark');
    fireEvent.click(screen.getByRole('button'));
    const dark = getPopoverSurface().className;
    cleanup();
    renderPicker('light');
    fireEvent.click(screen.getByRole('button'));
    expect(getPopoverSurface().className).toBe(dark);
  });
});
