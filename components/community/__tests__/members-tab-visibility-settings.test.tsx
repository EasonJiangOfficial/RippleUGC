// @vitest-environment jsdom
/**
 * Leader settings → student Members tab.
 *
 * #1309 hardcoded the Members tab away, so Settings → Member blocks /
 * "Show community analytics to members" saved but student view never changed.
 * The tab is back, gated by `membersEnabled` (SSR from isMembersTabEnabled).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const searchParams = { tab: null as string | null };
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (k: string) => (k === "tab" ? searchParams.tab : null),
  }),
}));

function stub(testId: string) {
  return () => <div data-testid={testId} />;
}
vi.mock("@/app/community-view/[communityId]/MemberLeaderboardClient", () => ({
  MemberLeaderboardClient: stub("view-members"),
}));
vi.mock("@/components/community/MemberCourseView", () => ({
  MemberCourseView: stub("view-course"),
}));
vi.mock("@/components/community/MemberRoadmapView", () => ({
  MemberRoadmapView: stub("view-roadmap"),
}));
vi.mock("@/components/community/MemberOpportunitiesView", () => ({
  MemberOpportunitiesView: stub("view-opportunities"),
}));
vi.mock("@/components/community/MemberTodoView", () => ({
  MemberTodoView: stub("view-todos"),
}));
vi.mock("@/components/community/MemberWeeklyGoalsView", () => ({
  MemberWeeklyGoalsView: stub("view-weekly-goals"),
}));

import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.tab = null;
});

describe("CommunityMemberTabs · membersEnabled (leader analytics hide/show)", () => {
  it("leader flag OFF: no Members tab and MemberLeaderboardClient never mounts", () => {
    render(
      <CommunityMemberTabs communityId="c-1" membersEnabled={false} />,
    );

    expect(screen.queryByRole("button", { name: /members/i })).toBeNull();
    expect(screen.queryByTestId("view-members")).toBeNull();
    expect(screen.getByTestId("view-course")).toBeTruthy();
  });

  it("leader flag ON: Members tab is present and mounts the leaderboard", () => {
    render(<CommunityMemberTabs communityId="c-1" membersEnabled />);

    expect(screen.getByRole("button", { name: /members/i })).toBeTruthy();
    expect(screen.getByTestId("view-members")).toBeTruthy();
  });

  it("flag OFF + ?tab=members deep-link: falls back to Course, never mounts Members", () => {
    searchParams.tab = "members";
    render(
      <CommunityMemberTabs communityId="c-1" membersEnabled={false} />,
    );

    expect(screen.getByTestId("view-course")).toBeTruthy();
    expect(screen.queryByTestId("view-members")).toBeNull();
    expect(screen.queryByRole("button", { name: /members/i })).toBeNull();
  });

  it("prop omitted (default): keeps the #1309 hide so existing callers stay Course-first", () => {
    render(<CommunityMemberTabs communityId="c-1" />);

    expect(screen.queryByRole("button", { name: /members/i })).toBeNull();
    expect(screen.getByTestId("view-course")).toBeTruthy();
  });
});
