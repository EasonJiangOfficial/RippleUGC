// @vitest-environment jsdom
/**
 * Component tests for GlobalNotificationBell — the AppLayout mount point
 * (components/layout/AppLayout.tsx) for the global notification bell,
 * gated on session.user.showNotificationBell (see lib/notification-bell-
 * visibility.ts and the JWT/session propagation in lib/auth.ts).
 *
 * NotificationInbox itself is mocked out — its own fetch/poll/render
 * behavior is out of scope here; this suite only proves the VISIBILITY GATE
 * at the real AppLayout mount point, not just the pure predicate in
 * isolation (a mutation to the JSX conditional here must be catchable).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: mockUseSession }));

vi.mock("@/components/notifications/NotificationInbox", () => ({
  NotificationInbox: () => <div data-testid="notification-inbox" />,
}));

import { GlobalNotificationBell } from "@/components/layout/GlobalNotificationBell";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GlobalNotificationBell", () => {
  it("renders the bell for a creator session (no claim at all — undefined reads as true)", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "CREATOR" } },
      status: "authenticated",
    });
    render(<GlobalNotificationBell />);
    expect(screen.getByTestId("notification-inbox")).toBeTruthy();
  });

  it("renders the bell for an admin session (no claim)", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "CREATOR", adminRole: "ADMIN" } },
      status: "authenticated",
    });
    render(<GlobalNotificationBell />);
    expect(screen.getByTestId("notification-inbox")).toBeTruthy();
  });

  it("renders the bell for an org (BRAND) session with the pref explicitly true", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "BRAND", showNotificationBell: true } },
      status: "authenticated",
    });
    render(<GlobalNotificationBell />);
    expect(screen.getByTestId("notification-inbox")).toBeTruthy();
  });

  it("hides the bell for an org (BRAND) session with the pref explicitly false", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "BRAND", showNotificationBell: false } },
      status: "authenticated",
    });
    const { container } = render(<GlobalNotificationBell />);
    expect(screen.queryByTestId("notification-inbox")).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("renders the bell when there is no session yet (session data null)", () => {
    mockUseSession.mockReturnValue({ data: null, status: "loading" });
    render(<GlobalNotificationBell />);
    expect(screen.getByTestId("notification-inbox")).toBeTruthy();
  });

  /**
   * ⛳ THE BELL IS ANCHORED TO THE SHELL, NOT THE VIEWPORT.
   *
   * Owner, 2026-08-23: "announcment bar is messing up notifaction icon". While
   * the wrapper was `fixed top-2.5 right-3` the bell sat 10px from the top of
   * the WINDOW, which is where AppLayout's in-flow banner stack lives. Measured
   * in the browser before the fix: at 1440 the reconnect banner was 1440x48 with
   * its dismiss X at x=1360 and the bell at x=1388, y=10 — inside the banner and
   * 4px from the X. At 390 the same, banner 390x61.
   *
   * The wrapper is rendered after the banner stack in that flex column, so a
   * zero-height `relative` box starts below the last banner and the `absolute`
   * child offsets from there — no measurement, and correct for 0..3 banners of
   * any height. Verified after: bell y=58 at 1440, y=71 at 390, no overlap; and
   * with the banner dismissed it returns to y=10, exactly where it used to be.
   */
  it("is anchored in flow below the banner stack, never fixed to the viewport", () => {
    mockUseSession.mockReturnValue({
      data: { user: { role: "CREATOR" } },
      status: "authenticated",
    });
    const { container } = render(<GlobalNotificationBell />);
    const wrapper = container.firstElementChild as HTMLElement;

    // `fixed` is the bug. It ignores the banners entirely.
    expect(wrapper.className).not.toMatch(/\bfixed\b/);
    // Zero-height so it costs the shell no layout, positioned so the child can
    // offset from the bottom of the banner stack.
    expect(wrapper.className).toContain("relative");
    expect(wrapper.className).toContain("h-0");
    // Above page content, below the mobile slide-out menu (z-50).
    expect(wrapper.className).toContain("z-40");

    const inner = wrapper.firstElementChild as HTMLElement;
    expect(inner.className).toContain("absolute");
    expect(inner.className).toContain("top-2.5");
    expect(inner.className).toContain("right-3");
    // A hard-coded banner offset would be wrong for most banner states.
    expect(inner.className).not.toMatch(/top-(?!2\.5\b)[0-9]/);
  });
});
