// @vitest-environment jsdom
/**
 * Minimal render coverage for the community leader Course builder page.
 *
 * This page previously shipped the exact contrast bug from the owner's prod
 * screenshot: the "Add course" button fills with the themed brand primary
 * (`bg-[var(--color-primary)]`) but hardcoded `text-white` — unreadable when
 * a brand/community picks a light/cream primary color. The fix swaps the
 * hardcoded class for the computed `--color-primary-foreground` CSS var
 * (`lib/brand-theme.ts`), which already derives dark-ink-vs-white text from
 * the primary color's own luminance. This test pins the button's class so a
 * revert back to `text-white` is caught immediately.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import CourseBuilderPage from "@/app/community/course/page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CourseBuilderPage", () => {
  it('the "Add course" button derives its text color from --color-primary-foreground, never a hardcoded text-white', async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ courses: [] }),
        } as Response),
      ),
    );

    render(<CourseBuilderPage />);

    const button = await waitFor(() =>
      screen.getByRole("button", { name: /add course/i }),
    );

    expect(button.className).toContain("bg-[var(--color-primary)]");
    expect(button.className).toContain("text-[var(--color-primary-foreground)]");
    expect(button.className).not.toContain("text-white");
  });

  it("renders the empty state once courses load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ courses: [] }),
        } as Response),
      ),
    );

    render(<CourseBuilderPage />);

    expect(
      await screen.findByText(/No courses yet — create your first one above\./),
    ).toBeTruthy();
  });
});
