// @vitest-environment jsdom
/**
 * Student nav + Members/stats hidden. Owner: students see Course,
 * Opportunities, Resources. Not Members, not community stats, not
 * creator cards / rankings / View as.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const searchParams = { tab: null as string | null };
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (k: string) => (k === "tab" ? searchParams.tab : null),
  }),
  usePathname: () => "/dashboard",
}));

vi.mock("@/app/community-view/[communityId]/MemberLeaderboardClient", () => ({
  MemberLeaderboardClient: () => <div data-testid="view-members" />,
}));
vi.mock("@/components/community/MemberCourseView", () => ({
  MemberCourseView: () => <div data-testid="view-course" />,
}));
vi.mock("@/components/community/MemberOpportunitiesView", () => ({
  MemberOpportunitiesView: () => <div data-testid="view-opportunities" />,
}));
vi.mock("@/components/community/MemberResourcesView", () => ({
  MemberResourcesView: () => <div data-testid="view-resources" />,
}));
vi.mock("@/components/org/OrgCreatorsRoster", () => ({
  OrgCreatorsRoster: () => <div data-testid="creator-roster" />,
}));

import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";
import { CreatorProgramNav } from "@/components/layout/CreatorProgramNav";

const fetchMock = vi.fn();

function stubPrograms() {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    if (String(url).includes("/api/creator/programs")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            programs: [
              {
                id: "community-1",
                name: "Creator Catalyst",
                orgType: "COMMUNITY",
                roadmapEnabled: true,
                opportunitiesEnabled: true,
                relation: "MEMBER",
              },
            ],
          }),
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.tab = null;
  stubPrograms();
  vi.stubGlobal("fetch", fetchMock);
});

describe("student tab bar allowlist", () => {
  it("shows Course, Opportunities, Resources and nothing else", () => {
    render(
      <CommunityMemberTabs communityId="c-1" opportunitiesEnabled />,
    );
    expect(screen.getByRole("button", { name: /course/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /opportunities/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /resources/i })).toBeTruthy();
    for (const label of [/members/i, /roadmap/i, /to-dos/i, /weekly goals/i]) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }
  });

  it("never mounts Members stats, creator cards, rankings, or View as", () => {
    searchParams.tab = "members";
    render(
      <CommunityMemberTabs communityId="c-1" opportunitiesEnabled />,
    );
    expect(screen.queryByTestId("view-members")).toBeNull();
    expect(screen.queryByTestId("creator-roster")).toBeNull();
    expect(screen.queryByText(/view as/i)).toBeNull();
    expect(screen.queryByText(/leaderboard/i)).toBeNull();
    expect(screen.queryByText(/total views/i)).toBeNull();
    expect(screen.queryByText(/community analytics/i)).toBeNull();
    expect(screen.getByTestId("view-course")).toBeTruthy();
  });

  it("Resources is always present and opens on ?tab=resources", () => {
    searchParams.tab = "resources";
    render(<CommunityMemberTabs communityId="c-1" />);
    expect(screen.getByRole("button", { name: /resources/i })).toBeTruthy();
    expect(screen.getByTestId("view-resources")).toBeTruthy();
  });
});

describe("student sidebar allowlist", () => {
  it("deep-links Course, Opportunities, Resources and hides Members", async () => {
    render(<CreatorProgramNav />);
    await screen.findByText("Creator Catalyst");
    expect(screen.getByRole("link", { name: /^course$/i }).getAttribute("href")).toBe(
      "/community-view/community-1?tab=course",
    );
    expect(
      screen.getByRole("link", { name: /^opportunities$/i }).getAttribute("href"),
    ).toBe("/community-view/community-1?tab=opportunities");
    expect(
      screen.getByRole("link", { name: /^resources$/i }).getAttribute("href"),
    ).toBe("/community-view/community-1?tab=resources");
    expect(screen.queryByRole("link", { name: /members/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /roadmap/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /to-dos/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /weekly goals/i })).toBeNull();
  });

  it("keeps Resources when Opportunities is off", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      if (String(url).includes("/api/creator/programs")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              programs: [
                {
                  id: "community-1",
                  name: "Creator Catalyst",
                  orgType: "COMMUNITY",
                  roadmapEnabled: false,
                  opportunitiesEnabled: false,
                  relation: "MEMBER",
                },
              ],
            }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    render(<CreatorProgramNav />);
    await screen.findByText("Creator Catalyst");
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /^resources$/i })).toBeTruthy(),
    );
    expect(screen.queryByRole("link", { name: /members/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /opportunities/i })).toBeNull();
  });
});
