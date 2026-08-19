// @vitest-environment jsdom
/**
 * VisibilitySettingsCard — `disabled` (owner-only affordance).
 *
 * Authorization-UX fix (2026-07-22): showDashboardAlerts/showNotificationBell
 * are OWNER-only server-side on the BRAND surface (the whole PATCH
 * /api/brand/settings route is requireBrandOwner) but LEADER-wide (owner OR
 * manager) on the COMMUNITY surface (not in the community route's owner-only
 * field allowlist — see app/api/community/settings/route.ts). The card is
 * shared, so the CALLER decides via `disabled`: BrandSettingsSections passes
 * `disabled={!isOwner}`, CommunitySettingsSections passes nothing (always
 * enabled for a leader). This file pins the disabled rendering + the
 * defense-in-depth no-op save; it does NOT own the caller-wiring decision
 * (that's pinned in BrandSettingsSections.test.tsx / CommunitySettingsSections.test.tsx).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { VisibilitySettingsCard } from "@/components/settings/VisibilitySettingsCard";

const fetchMock = vi.fn();

function stubFetch(getPayload: Record<string, unknown>) {
  fetchMock.mockImplementation(
    (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({ ...getPayload, ...JSON.parse(String(init.body)) }),
        });
      }
      return Promise.resolve({
        ok: true,
        text: () => Promise.resolve(JSON.stringify(getPayload)),
      });
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("VisibilitySettingsCard · owner (default / disabled=false)", () => {
  it("renders both toggles and Save enabled, no Owner-only badge", async () => {
    stubFetch({ showDashboardAlerts: true, showNotificationBell: true });
    render(<VisibilitySettingsCard endpoint="/api/brand/settings" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(
      screen.getByTestId("show-dashboard-alerts-toggle"),
    ).not.toHaveAttribute("disabled");
    expect(
      screen.getByTestId("show-notification-bell-toggle"),
    ).not.toHaveAttribute("disabled");
    expect(screen.getByRole("button", { name: /save visibility/i })).not
      .toBeDisabled();
    expect(screen.queryByText(/owner only/i)).toBeNull();
  });

  it("lays description-heavy toggles in a single-column list, never 3-col", async () => {
    stubFetch({ showDashboardAlerts: true, showNotificationBell: true });
    render(<VisibilitySettingsCard endpoint="/api/brand/settings" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const grid = screen.getByTestId("settings-toggle-grid");
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).not.toContain("grid-cols-2");
    expect(grid.className).not.toContain("grid-cols-3");
  });
});

describe("VisibilitySettingsCard · disabled=true (manager, owner-only field on this surface)", () => {
  it("renders both toggles disabled, Save disabled, and shows the Owner-only badge", async () => {
    stubFetch({ showDashboardAlerts: true, showNotificationBell: true });
    render(
      <VisibilitySettingsCard endpoint="/api/brand/settings" disabled />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(screen.getByTestId("show-dashboard-alerts-toggle")).toBeDisabled();
    expect(screen.getByTestId("show-notification-bell-toggle")).toBeDisabled();
    const saveBtn = screen.getByRole("button", { name: /save visibility/i });
    expect(saveBtn).toBeDisabled();
    expect(screen.getByText(/owner only/i)).toBeTruthy();
  });

  it("never issues a PATCH even if Save is force-clicked (defense in depth)", async () => {
    stubFetch({ showDashboardAlerts: true, showNotificationBell: true });
    render(
      <VisibilitySettingsCard endpoint="/api/brand/settings" disabled />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fetchMock.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /save visibility/i }));

    // Give any accidental async handler a tick to fire, then assert nothing did.
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
