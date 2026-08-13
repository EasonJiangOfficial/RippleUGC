// @vitest-environment jsdom
/**
 * Guard: the app's dark-mode class must be toggled on `document.documentElement`
 * (<html>), never on some inner wrapper.
 *
 * Investigated (2026-08-13) as a candidate root cause for a reported
 * StatusPicker dark-mode defect (menu panel allegedly staying white in dark
 * mode) — REFUTED after reproduction: screenshots + computed-style probes on
 * origin/main showed the portalled menu correctly dark
 * (`background-color: rgb(24, 24, 27)`, matching `--surface` in `.dark`).
 *
 * The reason it can't happen today: every portal in this app
 * (`StatusPicker`, `DateTimePicker`, `Modal`, `SlideoutPanel`, Radix
 * `*.Portal` primitives, ...) renders into `document.body`, which is always
 * a descendant of `document.documentElement`. `ThemeProvider` puts `.dark` /
 * `.light` on `document.documentElement` itself (see lib/theme-context.tsx),
 * so every CSS custom property defined on `:root`/`.dark` in app/globals.css
 * is inherited by anything portalled into `body` — there is no wrapper to
 * "escape". If a future refactor moved the theme class onto some div inside
 * body instead of onto <html>, every portalled overlay's `surface-card` /
 * `border-themed` / `text-themed` tokens would go stale (this test fails).
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { ThemeProvider, useTheme } from "@/lib/theme-context";

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("light", "dark");
  localStorage.clear();
});

function Toggle() {
  const { setTheme } = useTheme();
  return (
    <button type="button" onClick={() => setTheme("dark")}>
      go dark
    </button>
  );
}

describe("theme-root-scope guard", () => {
  it("toggles the theme class on document.documentElement, not a wrapper", async () => {
    const { getByText } = render(
      <ThemeProvider>
        <Toggle />
      </ThemeProvider>,
    );

    await act(async () => {
      getByText("go dark").click();
    });

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    // The mechanism a portal-escapes-theme bug would break: document.body
    // (every portal's mount target) must be a descendant of the themed node.
    expect(document.documentElement.contains(document.body)).toBe(true);
  });
});
