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
 *   1. In dark mode (provider theme = "dark", no prop) the popover surface is
 *      the DARK token (`bg-gray-900/95`), NOT a raw light `bg-white` surface.
 *   2. In light mode (provider theme = "light", no prop) the popover surface
 *      is the LIGHT token (`bg-white/95`) — light mode is unchanged.
 *   3. An explicit `theme` prop still overrides the context (escape hatch).
 *   4. The time-view inputs are theme-aware: no forced `text-white` /
 *      `bg-white/5` on a light surface in light mode.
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
function getPopoverSurface(): HTMLElement {
  const wrapper = document.querySelector('.fixed.z-\\[9999\\]') as HTMLElement | null;
  expect(wrapper).not.toBeNull();
  const surface = wrapper!.querySelector('.rounded-2xl') as HTMLElement | null;
  expect(surface).not.toBeNull();
  return surface!;
}

describe('<DateTimePicker /> — dark-mode adaptation', () => {
  it('dark mode (no theme prop): popover uses the dark surface token, not raw bg-white', () => {
    renderPicker('dark');
    fireEvent.click(screen.getByRole('button'));

    const surface = getPopoverSurface();
    // Dark surface present…
    expect(surface.className).toContain('bg-gray-900/95');
    // …and crucially NOT a forced light surface that would leave white-on-light.
    expect(surface.className).not.toMatch(/\bbg-white\/95\b/);
    expect(surface.className).not.toMatch(/\bbg-white(?![\w/-])/);
  });

  it('light mode (no theme prop): popover keeps the light surface — unchanged', () => {
    renderPicker('light');
    fireEvent.click(screen.getByRole('button'));

    const surface = getPopoverSurface();
    expect(surface.className).toContain('bg-white/95');
    expect(surface.className).not.toContain('bg-gray-900/95');
  });

  it('explicit theme prop overrides the live context (escape hatch preserved)', () => {
    // App in dark mode, but caller forces light → light popover.
    renderPicker('dark', { theme: 'light' });
    fireEvent.click(screen.getByRole('button'));

    const surface = getPopoverSurface();
    expect(surface.className).toContain('bg-white/95');
    expect(surface.className).not.toContain('bg-gray-900/95');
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
      expect(input.className).toContain('text-gray-900');
      expect(input.className).not.toMatch(/\btext-white\b/);
      expect(input.className).not.toMatch(/\bbg-white\/5\b/);
    }
  });

  it('time-view inputs are theme-aware: dark inputs read white-on-dark in dark mode', async () => {
    renderPicker('dark');
    fireEvent.click(screen.getByRole('button'));

    const surface = getPopoverSurface();
    fireEvent.click(within(surface).getByRole('button', { name: 'Time' }));

    const inputs = await within(surface).findAllByRole('textbox');
    for (const input of inputs) {
      expect(input.className).toContain('text-white');
      expect(input.className).not.toContain('text-gray-900');
    }
  });
});
