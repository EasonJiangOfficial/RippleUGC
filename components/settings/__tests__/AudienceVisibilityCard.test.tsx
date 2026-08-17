// @vitest-environment jsdom
/**
 * AudienceVisibilityCard — one visibility card with Creators | Team members tabs.
 *
 * Page-level Settings tabs (Creator / Community / Brand) stay on
 * app/settings/page.tsx. This is a SECOND tab bar inside Community/Brand.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
  STAFF_NAV_KEYS,
} from "@/lib/org/hideable-nav-items";

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      text: async () =>
        JSON.stringify({
          hiddenNavItems: [],
          hiddenMemberBlocks: [],
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
          showMemberCommunityAnalytics: true,
          opportunitiesEnabled: true,
        }),
      json: async () => ({}),
    })),
  );
}

function renderCard(memberBlocksInert = false) {
  return render(
    <AudienceVisibilityCard
      endpoint="/api/community/settings"
      items={COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS}
      memberBlocksInert={memberBlocksInert}
    />,
  );
}

beforeEach(() => {
  stubFetch();
});

describe("AudienceVisibilityCard · inner tabs", () => {
  it("starts on Creators and shows the creator sidebar list", async () => {
    renderCard();
    expect(screen.getByTestId("audience-visibility-card")).toBeTruthy();
    expect(
      screen.getByRole("tablist", { name: "Creator or team member visibility" }),
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Creators" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByRole("tab", { name: "Team members" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("creator-sidebar-dashboard-toggle")).toBeTruthy(),
    );
    expect(screen.getByRole("heading", { name: "Navbar items" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeTruthy();
    const navbar = screen.getByTestId("creators-navbar-items");
    const dashboard = screen.getByTestId("creators-dashboard-cards");
    expect(navbar.contains(screen.getByTestId("creator-sidebar-dashboard-toggle"))).toBe(
      true,
    );
    expect(navbar.contains(screen.getByTestId("creator-sidebar-course-toggle"))).toBe(
      true,
    );
    expect(navbar.contains(screen.getByTestId("creator-sidebar-roadmap-toggle"))).toBe(
      true,
    );
    expect(navbar.contains(screen.getByTestId("creator-sidebar-opportunities-toggle"))).toBe(
      true,
    );
    expect(navbar.contains(screen.getByTestId("creator-sidebar-todos-toggle"))).toBe(
      true,
    );
    expect(navbar.contains(screen.getByTestId("creator-sidebar-weekly-goals-toggle"))).toBe(
      true,
    );
    expect(navbar.contains(screen.getByTestId("creator-sidebar-resources-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-standing-toggle"))).toBe(
      true,
    );
    expect(screen.queryByTestId("show-member-dashboard-roadmap-toggle")).toBeNull();
    expect(screen.queryByTestId("alerts-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("creator-sidebar-alerts-toggle")).toBeNull();
    expect(screen.queryByTestId("opportunities-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("roadmap-enabled-toggle")).toBeNull();
    expect(screen.queryByTestId("todos-weekly-goals-enabled-toggle")).toBeNull();
    expect(dashboard.contains(screen.getByTestId("member-block-hero-toggle"))).toBe(true);
    expect(dashboard.contains(screen.getByTestId("member-block-heroMembers-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-heroVideos-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-heroViews-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-trends-toggle"))).toBe(true);
    expect(dashboard.contains(screen.getByTestId("member-block-cadence-toggle"))).toBe(true);
    expect(dashboard.contains(screen.getByTestId("member-block-moneyTrend-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-engagement-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-joins-toggle"))).toBe(true);
    expect(dashboard.contains(screen.getByTestId("member-block-viewsTrend-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-content-toggle"))).toBe(true);
    expect(dashboard.contains(screen.getByTestId("member-block-viewsByPlatform-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-videosByPlatform-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-viewDistribution-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-leaderboard-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-ownStats-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-overviewAudience-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-overviewPayouts-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-rosterActivity-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-rosterAvgViews-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-rosterEngagement-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-rosterMomentum-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-shareVideos-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-topVideos-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.getByTestId("member-block-latestPosts-toggle"))).toBe(
      true,
    );
    expect(dashboard.contains(screen.queryByTestId("member-block-course-toggle"))).toBe(
      false,
    );
    expect(screen.queryByText(/^Team$/)).toBeNull();
    expect(screen.queryByText(/^Editors$/)).toBeNull();
    expect(screen.queryByText(/^VAs$/)).toBeNull();
    expect(screen.queryByText(/save sidebar items/i)).toBeNull();
    for (const key of STAFF_NAV_KEYS) {
      expect(screen.queryByTestId(`sidebar-item-${key}-toggle`)).toBeNull();
    }
    expect(screen.queryByTestId("sidebar-item-alerts-toggle")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-leaderboard-toggle")).toBeNull();
    expect(screen.getAllByTestId("audience-creators-save")).toHaveLength(1);
    expect(screen.queryByRole("tablist", { name: "Settings sections" })).toBeNull();
  });

  it("Team members tab shows role picker plus Navbar and Dashboard", async () => {
    renderCard();
    fireEvent.click(screen.getByTestId("audience-tab-members"));
    expect(screen.getByTestId("audience-tab-members").getAttribute("aria-selected")).toBe(
      "true",
    );
    await waitFor(() =>
      expect(screen.getByTestId("staff-owner-ungated-note")).toBeTruthy(),
    );
    expect(screen.getByRole("tablist", { name: "Staff role visibility" })).toBeTruthy();
    expect(screen.getByTestId("staff-role-tab-manager").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByTestId("staff-role-tab-editor")).toBeTruthy();
    expect(screen.getByTestId("staff-role-tab-va")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Navbar" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeTruthy();
    expect(screen.getByTestId("staff-manager-nav-roadmap-toggle")).toBeTruthy();
    expect(screen.getByTestId("team-alerts-enabled-toggle")).toBeTruthy();
    expect(screen.getByTestId("staff-manager-nav-team-toggle")).toBeTruthy();
    expect(screen.getByTestId("staff-manager-card-analytics-toggle")).toBeTruthy();
    expect(screen.queryByTestId("creator-sidebar-dashboard-toggle")).toBeNull();
    expect(screen.queryByTestId("show-member-dashboard-roadmap-toggle")).toBeNull();
    const saves = screen.getAllByTestId("audience-members-save");
    expect(saves).toHaveLength(1);
  });

  it("VA Roadmap off does not turn Manager Roadmap off", async () => {
    renderCard();
    fireEvent.click(screen.getByTestId("audience-tab-members"));
    await waitFor(() =>
      expect(screen.getByTestId("staff-manager-nav-roadmap-toggle")).toBeTruthy(),
    );
    expect(
      screen.getByTestId("staff-manager-nav-roadmap-toggle").getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByTestId("staff-role-tab-va"));
    fireEvent.click(screen.getByTestId("staff-va-nav-roadmap-toggle"));
    expect(
      screen.getByTestId("staff-va-nav-roadmap-toggle").getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(screen.getByTestId("staff-role-tab-manager"));
    expect(
      screen.getByTestId("staff-manager-nav-roadmap-toggle").getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("passes memberBlocksInert through on the Team members tab", async () => {
    renderCard(true);
    fireEvent.click(screen.getByTestId("audience-tab-members"));
    await waitFor(() =>
      expect(screen.getByTestId("member-blocks-inert-note")).toBeTruthy(),
    );
  });

  it("brand Creators still shows Dashboard per-card toggles, not staff chrome", async () => {
    renderCard(true);
    await waitFor(() =>
      expect(screen.getByTestId("creators-dashboard-cards")).toBeTruthy(),
    );
    expect(screen.getByRole("heading", { name: "Navbar items" })).toBeTruthy();
    expect(screen.getByTestId("creator-sidebar-dashboard-toggle")).toBeTruthy();
    expect(screen.getByTestId("creator-sidebar-roadmap-toggle")).toBeTruthy();
    expect(screen.getByTestId("creator-sidebar-todos-toggle")).toBeTruthy();
    expect(screen.getByTestId("creator-sidebar-weekly-goals-toggle")).toBeTruthy();
    expect(screen.queryByTestId("creator-sidebar-opportunities-toggle")).toBeNull();
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeTruthy();
    expect(screen.getByTestId("member-block-hero-toggle")).toBeTruthy();
    expect(screen.getByTestId("member-block-standing-toggle")).toBeTruthy();
    expect(screen.queryByTestId("member-block-course-toggle")).toBeNull();
    expect(screen.getByTestId("trend-card-toggles")).toBeTruthy();
    expect(screen.getByTestId("hero-card-toggles")).toBeTruthy();
    expect(screen.getByTestId("content-card-toggles")).toBeTruthy();
    for (const key of STAFF_NAV_KEYS) {
      expect(screen.queryByTestId(`sidebar-item-${key}-toggle`)).toBeNull();
    }
  });

  it("copy never says one list applies to the sidebar and members", () => {
    renderCard();
    expect(screen.queryByText(/your sidebar and your members/i)).toBeNull();
    fireEvent.click(screen.getByTestId("audience-tab-members"));
    expect(screen.queryByText(/your sidebar and your members/i)).toBeNull();
  });
});

describe("AudienceVisibilityCard · sections no longer stack three cards", () => {
  it("Community and Brand mount the one card, not the three stacked cards", () => {
    const root = process.cwd();
    const community = readFileSync(
      join(root, "components/settings/CommunitySettingsSections.tsx"),
      "utf8",
    );
    const brand = readFileSync(
      join(root, "components/settings/BrandSettingsSections.tsx"),
      "utf8",
    );
    expect(community).toContain("AudienceVisibilityCard");
    expect(brand).toContain("AudienceVisibilityCard");
    expect(community).not.toContain("<SidebarItemsSettingsCard");
    expect(community).not.toContain("<MemberDashboardVisibilityCard");
    expect(community).not.toContain("<MemberBlocksSettingsCard");
    expect(brand).not.toContain("<SidebarItemsSettingsCard");
    expect(brand).not.toContain("<MemberDashboardVisibilityCard");
    expect(brand).not.toContain("<MemberBlocksSettingsCard");
  });
});
