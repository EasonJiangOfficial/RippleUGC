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
    expect(
      screen.getByTestId("todos-weekly-goals-enabled-toggle"),
    ).not.toHaveAttribute("disabled");
    expect(screen.getByRole("button", { name: /save features/i })).not
      .toBeDisabled();
    expect(screen.queryByText(/owner only/i)).toBeNull();
  });

  it("lays description-heavy toggles in a single-column list, never 3-col", async () => {
    stubFetch({ roadmapEnabled: true, alertsEnabled: true });
    render(<FeaturesSettingsCard endpoint="/api/brand/settings" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const grid = screen.getByTestId("settings-toggle-grid");
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).not.toContain("grid-cols-2");
    expect(grid.className).not.toContain("grid-cols-3");
  });
});

/**
 * ORG-WIDE To-Dos + Weekly Goals master toggle (owner, 2026-08-09: *"by default
 * it should be on, you should be able to disable it for everyone in
 * settings"*). Unlike the Opportunities toggle — deliberately COMMUNITY-only —
 * this one is on BOTH lenses, because both mount the same leader member-ops card.
 */
describe("FeaturesSettingsCard · To-dos & Weekly goals master toggle", () => {
  it.each(["/api/brand/settings", "/api/community/settings"])(
    "%s: renders the toggle, ON by default when the payload omits the field",
    async (endpoint) => {
      stubFetch({ roadmapEnabled: true, alertsEnabled: true });
      render(<FeaturesSettingsCard endpoint={endpoint} />);
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const toggle = screen.getByTestId("todos-weekly-goals-enabled-toggle");
      expect(toggle).toBeTruthy();
      expect(toggle).toBeChecked();
    },
  );

  it("reflects a stored OFF value", async () => {
    stubFetch({
      roadmapEnabled: true,
      alertsEnabled: true,
      todosAndWeeklyGoalsEnabled: false,
    });
    render(<FeaturesSettingsCard endpoint="/api/brand/settings" />);
    await waitFor(() =>
      expect(
        screen.getByTestId("todos-weekly-goals-enabled-toggle"),
      ).not.toBeChecked(),
    );
  });

  it("PATCHes the field from BOTH lenses (unlike opportunitiesEnabled)", async () => {
    stubFetch({ roadmapEnabled: true, alertsEnabled: true });
    render(<FeaturesSettingsCard endpoint="/api/brand/settings" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("todos-weekly-goals-enabled-toggle"));
    fireEvent.click(screen.getByRole("button", { name: /save features/i }));

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        (c: unknown[]) => (c[1] as RequestInit | undefined)?.method === "PATCH",
      );
      expect(patch).toBeTruthy();
      const body = JSON.parse(String((patch![1] as RequestInit).body));
      expect(body.todosAndWeeklyGoalsEnabled).toBe(false);
      // The brand mount must still never put opportunitiesEnabled on the wire.
      expect(body).not.toHaveProperty("opportunitiesEnabled");
    });
  });

  it("is disabled for a non-owner, like every other field on this card", async () => {
    stubFetch({ roadmapEnabled: true, alertsEnabled: true });
    render(<FeaturesSettingsCard endpoint="/api/brand/settings" disabled />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(
      screen.getByTestId("todos-weekly-goals-enabled-toggle"),
    ).toBeDisabled();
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
