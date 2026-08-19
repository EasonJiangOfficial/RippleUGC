// @vitest-environment jsdom
/**
 * Creators navbar is the one place to hide creator program tabs.
 * Those toggles write the old Features kill keys so jobs still stop.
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

import { AudienceVisibilityCard } from "@/components/settings/AudienceVisibilityCard";
import {
  COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS,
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

const CREATOR_NAVBAR_IDS = [
  "creator-sidebar-dashboard-toggle",
  "creator-sidebar-course-toggle",
  "creator-sidebar-roadmap-toggle",
  "creator-sidebar-opportunities-toggle",
  "creator-sidebar-todos-toggle",
  "creator-sidebar-weekly-goals-toggle",
  "creator-sidebar-resources-toggle",
] as const;

describe("Creators navbar matches the creator sidebar", () => {
  it("Community and Brand settings no longer mount a Features card", () => {
    for (const file of [
      "components/settings/CommunitySettingsSections.tsx",
      "components/settings/BrandSettingsSections.tsx",
    ]) {
      const src = readFileSync(join(process.cwd(), file), "utf8");
      expect(src).not.toMatch(/<FeaturesSettingsCard/);
      expect(src).not.toMatch(/features-org-kill-note/);
      expect(src).not.toMatch(/Save Features/);
    }
  });

  it("Creators navbar lists the live sidebar tabs and not Alerts", async () => {
    stubFetch(PAYLOAD);
    render(
      <AudienceVisibilityCard
        endpoint="/api/community/settings"
        items={COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("creator-sidebar-dashboard-toggle")).toBeTruthy(),
    );
    const navbar = screen.getByTestId("creators-navbar-items");
    for (const id of CREATOR_NAVBAR_IDS) {
      expect(navbar.contains(screen.getByTestId(id))).toBe(true);
    }
    expect(screen.queryByTestId("alerts-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("creator-sidebar-alerts-toggle")).toBeNull();
    expect(screen.queryByTestId("roadmap-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("todos-weekly-goals-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("opportunities-enabled-toggle")).toBeNull();
    expect(screen.queryByText(/under Features/i)).toBeNull();
    expect(screen.getByTestId("creators-dashboard-cards")).toBeTruthy();
  });

  it("Creators save writes the old Features kill keys, not Team members flags", async () => {
    stubFetch(PAYLOAD);
    render(
      <AudienceVisibilityCard
        endpoint="/api/community/settings"
        items={COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("creator-sidebar-roadmap-toggle")).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId("creator-sidebar-roadmap-toggle"));
    fireEvent.click(screen.getByTestId("creator-sidebar-todos-toggle"));
    fireEvent.click(screen.getByTestId("creator-sidebar-opportunities-toggle"));
    fireEvent.click(screen.getByTestId("creator-sidebar-course-toggle"));
    fireEvent.click(screen.getByTestId("creator-sidebar-dashboard-toggle"));
    fireEvent.click(screen.getByTestId("creator-sidebar-resources-toggle"));
    fireEvent.click(screen.getByTestId("audience-creators-save"));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0]).toMatchObject({
      roadmapEnabled: false,
      todosAndWeeklyGoalsEnabled: false,
      opportunitiesEnabled: false,
    });
    expect(patchBodies[0].hiddenMemberBlocks).toEqual(
      expect.arrayContaining(["course", "dashboard", "resources"]),
    );
    expect(patchBodies[0]).not.toHaveProperty("alertsEnabled");
    expect(patchBodies[0]).not.toHaveProperty("showMemberDashboardRoadmap");
    expect(patchBodies[0]).not.toHaveProperty("showMemberDashboardTodos");
  });

  it("Team members still has per-audience hide, not creator kill keys", async () => {
    stubFetch(PAYLOAD);
    render(
      <AudienceVisibilityCard
        endpoint="/api/community/settings"
        items={COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS}
      />,
    );
    fireEvent.click(screen.getByTestId("audience-tab-members"));
    await waitFor(() =>
      expect(screen.getByTestId("staff-manager-nav-roadmap-toggle")).toBeTruthy(),
    );
    expect(screen.getByTestId("staff-role-tab-manager")).toBeTruthy();
    expect(screen.getByTestId("staff-manager-nav-roadmap-toggle")).toBeTruthy();
    expect(screen.queryByTestId("creator-sidebar-roadmap-toggle")).toBeNull();
    expect(screen.queryByTestId("alerts-enabled-toggle")).toBeNull();
    expect(screen.getByTestId("team-alerts-enabled-toggle")).toBeTruthy();
    fireEvent.click(screen.getByTestId("staff-role-tab-va"));
    fireEvent.click(screen.getByTestId("staff-va-nav-roadmap-toggle"));
    fireEvent.click(screen.getByTestId("team-alerts-enabled-toggle"));
    fireEvent.click(screen.getByTestId("audience-members-save"));
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0].hiddenNavItems).toEqual(
      expect.arrayContaining(["staff:va:roadmap"]),
    );
    expect(patchBodies[0].hiddenNavItems).not.toEqual(
      expect.arrayContaining(["staff:manager:roadmap"]),
    );
    expect(patchBodies[0].alertsEnabled).toBe(false);
    expect(patchBodies[0]).not.toHaveProperty("roadmapEnabled");
    expect(patchBodies[0]).not.toHaveProperty("todosAndWeeklyGoalsEnabled");
    expect(patchBodies[0]).not.toHaveProperty("opportunitiesEnabled");
    expect(patchBodies[0]).not.toHaveProperty("showMemberDashboardRoadmap");
  });
});

describe("creator navbar off still stops Features-gated jobs", () => {
  it("roadmapEnabled false hides Roadmap even when team visibility is on", () => {
    expect(
      visibleStudentNavTabs({
        roadmapEnabled: false,
        showMemberDashboardRoadmap: true,
      }),
    ).not.toContain("roadmap");
  });

  it("team Roadmap flag does not hide creator Roadmap", () => {
    expect(
      visibleStudentNavTabs({
        roadmapEnabled: true,
        showMemberDashboardRoadmap: false,
      }),
    ).toContain("roadmap");
  });

  it("creator Dashboard and Resources off hide those tabs", () => {
    expect(
      visibleStudentNavTabs({
        dashboardEnabled: false,
        resourcesEnabled: false,
      }),
    ).toEqual([
      "course",
      "recorded-calls",
      "roadmap",
      "opportunities",
      "todos",
      "weekly-goals",
    ]);
  });

  it("todosAndWeeklyGoalsEnabled false hides both tabs even when team visibility is on", () => {
    const tabs = visibleStudentNavTabs({
      todosAndWeeklyGoalsEnabled: false,
      showMemberDashboardTodos: true,
    });
    expect(tabs).not.toContain("todos");
    expect(tabs).not.toContain("weekly-goals");
  });

  it("opportunitiesEnabled false hides Opportunities on the creator nav", () => {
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

  it("hiddenNavItems still cannot double-gate Features products", () => {
    expect(HIDEABLE_NAV_KEYS.has("roadmap")).toBe(false);
    expect(HIDEABLE_NAV_KEYS.has("alerts")).toBe(false);
    expect(HIDEABLE_NAV_KEYS.has("opportunities")).toBe(false);
  });

  it("alerts worker still filters on alertsEnabled", () => {
    const src = readFileSync(
      join(process.cwd(), "worker/creator-trend-alerts.ts"),
      "utf8",
    );
    expect(src).toMatch(/alertsEnabled:\s*true/);
  });

  it("todo reminder jobs still filter on todosAndWeeklyGoalsEnabled", () => {
    const src = readFileSync(
      join(process.cwd(), "worker/creator-todo-reminders.ts"),
      "utf8",
    );
    expect(src).toMatch(/todosAndWeeklyGoalsEnabled/);
  });
});
