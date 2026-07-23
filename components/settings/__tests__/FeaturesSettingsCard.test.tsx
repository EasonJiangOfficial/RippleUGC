// @vitest-environment jsdom
/**
 * FeaturesSettingsCard — `disabled` (owner-only affordance).
 *
 * Authorization-UX fix (2026-07-22): roadmapEnabled/alertsEnabled/
 * opportunitiesEnabled are OWNER-only server-side on BOTH surfaces — the
 * whole brand route (requireBrandOwner) and the community route's explicit
 * owner-only field allowlist — so both BrandSettingsSections and
 * CommunitySettingsSections pass `disabled={!isOwner}`. See
 * features-settings-card-opportunities.test.tsx for the Opportunities-toggle
 * visibility/wire-isolation coverage; this file owns the disabled rendering.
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

import { FeaturesSettingsCard } from "@/components/settings/FeaturesSettingsCard";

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

describe("FeaturesSettingsCard · owner (default / disabled=false)", () => {
  it("renders toggles and Save enabled, no Owner-only badge", async () => {
    stubFetch({ roadmapEnabled: true, alertsEnabled: true });
    render(<FeaturesSettingsCard endpoint="/api/brand/settings" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(screen.getByTestId("roadmap-enabled-toggle")).not.toHaveAttribute(
      "disabled",
    );
    expect(screen.getByTestId("alerts-enabled-toggle")).not.toHaveAttribute(
      "disabled",
    );
    expect(screen.getByRole("button", { name: /save features/i })).not
      .toBeDisabled();
    expect(screen.queryByText(/owner only/i)).toBeNull();
  });
});

describe("FeaturesSettingsCard · disabled=true (manager, owner-only on both surfaces)", () => {
  it("brand mount: toggles + Save disabled, badge shown", async () => {
    stubFetch({ roadmapEnabled: true, alertsEnabled: true });
    render(<FeaturesSettingsCard endpoint="/api/brand/settings" disabled />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(screen.getByTestId("roadmap-enabled-toggle")).toBeDisabled();
    expect(screen.getByTestId("alerts-enabled-toggle")).toBeDisabled();
    expect(screen.getByRole("button", { name: /save features/i })).toBeDisabled();
    expect(screen.getByText(/owner only/i)).toBeTruthy();
  });

  it("community mount: the Opportunities toggle is ALSO disabled", async () => {
    stubFetch({
      roadmapEnabled: true,
      alertsEnabled: true,
      opportunitiesEnabled: true,
    });
    render(
      <FeaturesSettingsCard
        endpoint="/api/community/settings"
        showOpportunities
        disabled
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByTestId("opportunities-enabled-toggle")).toBeDisabled();
  });

  it("never issues a PATCH even if Save is force-clicked (defense in depth)", async () => {
    stubFetch({ roadmapEnabled: true, alertsEnabled: true });
    render(<FeaturesSettingsCard endpoint="/api/brand/settings" disabled />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fetchMock.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /save features/i }));
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
