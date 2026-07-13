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
});
