// @vitest-environment jsdom
/**
 * DateTimePicker — dark-mode adaptation regression test.
 *
 * The bug: the portaled date/time popover did NOT follow the app's theme.
 * The `theme` prop defaulted to a static "dark", so every callsite that
 * omitted it forced a dark popover even in light mode, and the two finances
 * callsites that hardcoded `theme="light"` forced a LIGHT popover (white
 * surface) in dark mode — leaving a light background under themed/white text.
 *
 * The fix: when no explicit `theme` prop is passed, the picker reads the live
 * theme from `useTheme()` so the portaled overlay adapts like every other
 * popup. These tests pin that behaviour:
 *
 * ═══ MECHANISM CHANGE — read before editing an assertion ══════════════════
 * These tests originally asserted the LITERAL classes each branch painted,
 * because the picker chose them itself: a `const isLight` drove ~32 ternaries.
 * That switch is gone. The popover now stamps its effective theme as a CLASS
 * on the portal wrapper, and the subtree paints flipping TOKENS which resolve
 * under `.light` / `.dark` — the same mechanism the app root uses.
 *
 * So the assertions moved with it, and the intent is identical:
 *
 *   1. In dark mode (provider theme = "dark", no prop) the portal wrapper
 *      carries `dark`, so the surface token resolves dark — and the surface
 *      is a token, never a raw light `bg-white` literal.
 *   2. In light mode the wrapper carries `light` — light mode is unchanged.
 *   3. An explicit `theme` prop still overrides the context (escape hatch).
 *      This is the load-bearing one: `effectiveTheme` briefly went UNUSED
 *      during the refactor, which would have silently killed the prop.
 *   4. The time-view inputs are theme-aware: they paint `text-themed`, never
 *      a hardcoded `text-white` (white-on-white in light mode) or a
 *      hardcoded `text-gray-900` (dark-on-dark in dark mode).
 *
 * Asserting the token + the scoping class is strictly stronger than asserting
 * a literal: a literal only proves ONE branch painted, whereas a missing
 * wrapper class breaks BOTH modes and fails here immediately.
 */

import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { DateTimePicker } from '@/components/ui/DateTimePicker';
import { ThemeProvider } from '@/lib/theme-context';
import { ToastProvider } from '@/lib/toast-context';

function renderPicker(
  theme: 'dark' | 'light',
  props: Partial<React.ComponentProps<typeof DateTimePicker>> = {},
) {
  // The ThemeProvider seeds from localStorage on mount; set it before render
  // so the live context resolves to the desired mode for the no-prop path.
  window.localStorage.setItem('theme', theme);
  return render(
    <ThemeProvider>
      <ToastProvider>
        <DateTimePicker value="2026-06-08T14:30" onChange={() => {}} {...props} />
      </ToastProvider>
    </ThemeProvider>,
  );
}

// The popover surface is the bordered card directly inside the portaled,
// position:fixed wrapper. We locate it by its stable structural classes.
function getPopoverWrapper(): HTMLElement {
  // ToastProvider ALSO renders a `.fixed.z-[9999]` container, so a bare
  // querySelector can return the toast stack depending on DOM order. Pick the
  // one that actually holds the popover card.
  const candidates = Array.from(
    document.querySelectorAll('.fixed.z-\\[9999\\]'),
  ) as HTMLElement[];
  const wrapper = candidates.find((el) => el.querySelector('.rounded-2xl')) ?? null;
  expect(wrapper).not.toBeNull();
  return wrapper!;
}

function getPopoverSurface(): HTMLElement {
  const wrapper = getPopoverWrapper();
  const surface = wrapper!.querySelector('.rounded-2xl') as HTMLElement | null;
  expect(surface).not.toBeNull();
  return surface!;
}

describe('<DateTimePicker /> — dark-mode adaptation', () => {
  it('dark mode (no theme prop): popover uses the dark surface token, not raw bg-white', () => {
    renderPicker('dark');
    fireEvent.click(screen.getByRole('button'));

    // The scoping class is what makes the token resolve dark…
    expect(getPopoverWrapper().className.split(/\s+/)).toContain('dark');
    const surface = getPopoverSurface();
    expect(surface.className).toContain('bg-[var(--surface)]');
    // …and crucially NOT a forced light surface that would leave white-on-light.
    expect(surface.className).not.toMatch(/\bbg-white\/95\b/);
    expect(surface.className).not.toMatch(/\bbg-white(?![\w/-])/);
    expect(surface.className).not.toContain('bg-gray-900/95');
  });

  it('light mode (no theme prop): popover keeps the light surface — unchanged', () => {
    renderPicker('light');
    fireEvent.click(screen.getByRole('button'));

    expect(getPopoverWrapper().className.split(/\s+/)).toContain('light');
    const surface = getPopoverSurface();
    expect(surface.className).toContain('bg-[var(--surface)]');
    expect(surface.className).not.toContain('bg-gray-900/95');
  });

  it('explicit theme prop overrides the live context (escape hatch preserved)', () => {
    // App in dark mode, but caller forces light → light popover.
    renderPicker('dark', { theme: 'light' });
    fireEvent.click(screen.getByRole('button'));

    // The ONLY observable of the prop now: the wrapper is scoped `light`
    // even though the live context (and the app root) is `dark`.
    const wrapperClasses = getPopoverWrapper().className.split(/\s+/);
    expect(wrapperClasses).toContain('light');
    expect(wrapperClasses).not.toContain('dark');
  });

  it('time-view inputs are theme-aware: no forced white text on a light surface in light mode', async () => {
    renderPicker('light');
    fireEvent.click(screen.getByRole('button'));

    // Switch to the time view. Scope the tab lookup to the popover surface —
    // the trigger's "Select date & time" placeholder also matches /time/i.
    const surface = getPopoverSurface();
    fireEvent.click(within(surface).getByRole('button', { name: 'Time' }));
    // The hour/minute inputs must read dark-on-light in light mode, never the
    // old hardcoded `text-white` / `bg-white/5` (white-on-white). Await the
    // view transition (AnimatePresence mode="wait").
    const inputs = await within(surface).findAllByRole('textbox');
    expect(inputs.length).toBeGreaterThanOrEqual(2);
    for (const input of inputs) {
      expect(input.className).toContain('text-themed');
      expect(input.className).not.toMatch(/\btext-white\b/);
      expect(input.className).not.toMatch(/\btext-gray-900\b/);
      expect(input.className).not.toMatch(/\bbg-white\/5\b/);
    }
  });

  it('time-view inputs are theme-aware: dark inputs paint the flipping token, not a light literal', async () => {
    renderPicker('dark');
    fireEvent.click(screen.getByRole('button'));

    const surface = getPopoverSurface();
    fireEvent.click(within(surface).getByRole('button', { name: 'Time' }));

    const inputs = await within(surface).findAllByRole('textbox');
    for (const input of inputs) {
      expect(input.className).toContain('text-themed');
      expect(input.className).not.toMatch(/\btext-white\b/);
      expect(input.className).not.toContain('text-gray-900');
    }
  });
});
