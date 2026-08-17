// @vitest-environment jsdom
/**
 * One switch per product: Features is the org kill; What people see is
 * per-audience hide. Creators navbar must not twin Features keys.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
import { AudienceVisibilityCard } from "@/components/settings/AudienceVisibilityCard";
import {
  COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS,
  COMMUNITY_HIDEABLE_NAV_ITEMS,
  HIDEABLE_NAV_KEYS,
} from "@/lib/org/hideable-nav-items";
import { visibleStudentNavTabs } from "@/lib/community/student-nav";

const patchBodies: Record<string, unknown>[] = [];
const fetchMock = vi.fn();

function stubFetch(getPayload: Record<string, unknown>) {
  fetchMock.mockImplementation(
    (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        patchBodies.push(JSON.parse(String(init.body)));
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
  patchBodies.length = 0;
  vi.stubGlobal("fetch", fetchMock);
});

const PAYLOAD = {
  roadmapEnabled: true,
  alertsEnabled: true,
  todosAndWeeklyGoalsEnabled: true,
  opportunitiesEnabled: true,
  hiddenNavItems: [],
  hiddenMemberBlocks: [],
  showMemberDashboardRoadmap: true,
  showMemberDashboardTodos: true,
  showMemberCommunityAnalytics: true,
};

describe("one switch per product", () => {
  it("Features keeps the org kills; Creators navbar does not twin them", async () => {
    stubFetch(PAYLOAD);
    const { unmount } = render(
      <FeaturesSettingsCard
        endpoint="/api/community/settings"
        showOpportunities
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("roadmap-enabled-toggle")).toBeTruthy(),
    );
    expect(screen.getByTestId("alerts-enabled-toggle")).toBeTruthy();
    expect(screen.getByTestId("todos-weekly-goals-enabled-toggle")).toBeTruthy();
    expect(screen.getByTestId("opportunities-enabled-toggle")).toBeTruthy();
    expect(screen.getByTestId("features-org-kill-note").textContent).toMatch(
      /org-wide kill/i,
    );
    expect(screen.getByTestId("features-org-kill-note").textContent).toMatch(
      /Creators \/ Team members/,
    );
    expect(screen.queryByText(/\bEVERYONE\b/)).toBeNull();
    unmount();

    render(
      <AudienceVisibilityCard
        endpoint="/api/community/settings"
        items={COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("creator-sidebar-dashboard-toggle")).toBeTruthy(),
    );
    expect(screen.queryByTestId("roadmap-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("alerts-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("todos-weekly-goals-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("opportunities-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("show-member-dashboard-roadmap-toggle")).toBeNull();
    expect(screen.queryByTestId("creator-sidebar-todos-toggle")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-opportunities-toggle")).toBeNull();
    expect(screen.getByTestId("creators-dashboard-cards")).toBeTruthy();
  });

  it("Features save still writes the kill keys", async () => {
    stubFetch(PAYLOAD);
    render(
      <FeaturesSettingsCard
        endpoint="/api/community/settings"
        showOpportunities
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /save features/i }));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0]).toEqual({
      roadmapEnabled: true,
      alertsEnabled: true,
      todosAndWeeklyGoalsEnabled: true,
      opportunitiesEnabled: true,
    });
  });

  it("Creators save does not write Features kills or Team members flags", async () => {
    stubFetch(PAYLOAD);
    render(
      <AudienceVisibilityCard
        endpoint="/api/community/settings"
        items={COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("audience-creators-save")).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId("audience-creators-save"));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0]).not.toHaveProperty("roadmapEnabled");
    expect(patchBodies[0]).not.toHaveProperty("alertsEnabled");
    expect(patchBodies[0]).not.toHaveProperty("todosAndWeeklyGoalsEnabled");
    expect(patchBodies[0]).not.toHaveProperty("opportunitiesEnabled");
    expect(patchBodies[0]).not.toHaveProperty("showMemberDashboardRoadmap");
    expect(patchBodies[0]).not.toHaveProperty("showMemberDashboardTodos");
    expect(patchBodies[0]).toHaveProperty("hiddenMemberBlocks");
  });

  it("Team members still has per-audience hide, not Features kills", async () => {
    stubFetch(PAYLOAD);
    render(
      <AudienceVisibilityCard
        endpoint="/api/community/settings"
        items={COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS}
      />,
    );
    fireEvent.click(screen.getByTestId("audience-tab-members"));
    await waitFor(() =>
      expect(screen.getByTestId("show-member-dashboard-roadmap-toggle")).toBeTruthy(),
    );
    expect(screen.getByTestId("show-member-dashboard-todos-toggle")).toBeTruthy();
    expect(screen.getByTestId("show-member-community-analytics-toggle")).toBeTruthy();
    expect(screen.queryByTestId("roadmap-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("alerts-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("todos-weekly-goals-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("opportunities-enabled-toggle")).toBeNull();
    fireEvent.click(screen.getByTestId("audience-members-save"));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0]).toMatchObject({
      showMemberDashboardRoadmap: true,
      showMemberDashboardTodos: true,
      showMemberCommunityAnalytics: true,
    });
    expect(patchBodies[0]).not.toHaveProperty("roadmapEnabled");
    expect(patchBodies[0]).not.toHaveProperty("todosAndWeeklyGoalsEnabled");
    expect(patchBodies[0]).not.toHaveProperty("opportunitiesEnabled");
  });
});

describe("Features kill still stops the product; visibility only hides", () => {
  it("roadmapEnabled false hides Roadmap even when visibility is on", () => {
    expect(
      visibleStudentNavTabs({
        roadmapEnabled: false,
        showMemberDashboardRoadmap: true,
      }),
    ).not.toContain("roadmap");
  });

  it("showMemberDashboardRoadmap false hides Roadmap when Features is on", () => {
    expect(
      visibleStudentNavTabs({
        roadmapEnabled: true,
        showMemberDashboardRoadmap: false,
      }),
    ).not.toContain("roadmap");
  });

  it("todosAndWeeklyGoalsEnabled false hides both tabs even when visibility is on", () => {
    const tabs = visibleStudentNavTabs({
      todosAndWeeklyGoalsEnabled: false,
      showMemberDashboardTodos: true,
    });
    expect(tabs).not.toContain("todos");
    expect(tabs).not.toContain("weekly-goals");
  });

  it("opportunitiesEnabled false is the only Opportunities hide", () => {
    expect(
      visibleStudentNavTabs({ opportunitiesEnabled: false }),
    ).not.toContain("opportunities");
    expect(
      visibleStudentNavTabs({
        opportunitiesEnabled: true,
        showMemberDashboardRoadmap: false,
        showMemberDashboardTodos: false,
      }),
    ).toContain("opportunities");
  });

  it("hiddenNavItems cannot double-gate Features products", () => {
    expect(HIDEABLE_NAV_KEYS.has("roadmap")).toBe(false);
    expect(HIDEABLE_NAV_KEYS.has("alerts")).toBe(false);
    expect(HIDEABLE_NAV_KEYS.has("opportunities")).toBe(false);
    expect(COMMUNITY_HIDEABLE_NAV_ITEMS.map((i) => i.key)).not.toContain(
      "roadmap",
    );
    expect(COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS).toEqual([]);
  });

  it("alerts worker still filters on alertsEnabled", () => {
    const src = readFileSync(
      join(process.cwd(), "worker/creator-trend-alerts.ts"),
      "utf8",
    );
    expect(src).toMatch(/alertsEnabled:\s*true/);
  });
});
