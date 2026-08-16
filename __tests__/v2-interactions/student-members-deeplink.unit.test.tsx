// @vitest-environment jsdom
/**
 * `?tab=members` is gone. The real CommunityMemberTabs treats it as an
 * unrecognized tab and opens the first visible tab. The leaderboard never
 * mounts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const searchParams = { tab: null as string | null };
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (k: string) => (k === "tab" ? searchParams.tab : null),
  }),
}));

const memberLeaderboard = vi.fn();
vi.mock("@/app/community-view/[communityId]/MemberLeaderboardClient", () => ({
  MemberLeaderboardClient: (props: unknown) => {
    memberLeaderboard(props);
    return <div data-testid="view-members" />;
  },
}));
vi.mock("@/components/community/MemberCourseView", () => ({
  MemberCourseView: () => <div data-testid="view-course" />,
}));
vi.mock("@/components/community/MemberRoadmapView", () => ({
  MemberRoadmapView: () => <div data-testid="view-roadmap" />,
}));
vi.mock("@/components/community/MemberOpportunitiesView", () => ({
  MemberOpportunitiesView: () => <div data-testid="view-opportunities" />,
}));
vi.mock("@/components/community/MemberResourcesView", () => ({
  MemberResourcesView: () => <div data-testid="view-resources" />,
}));
vi.mock("@/components/community/MemberTodoView", () => ({
  MemberTodoView: () => <div data-testid="view-todos" />,
}));
vi.mock("@/components/community/MemberWeeklyGoalsView", () => ({
  MemberWeeklyGoalsView: () => <div data-testid="view-weekly-goals" />,
}));

import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.tab = null;
});

describe("retired ?tab=members deep link", () => {
  it("does not mount the leaderboard and falls back to Course", () => {
    searchParams.tab = "members";
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled />);

    expect(screen.queryByRole("tab", { name: /members/i })).toBeNull();
    expect(screen.queryByTestId("view-members")).toBeNull();
    expect(memberLeaderboard).not.toHaveBeenCalled();
    expect(screen.getByTestId("view-course")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /resources/i })).toBeTruthy();
  });

  it("?tab=resources still opens the GET-only library pane", () => {
    searchParams.tab = "resources";
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled />);

    expect(screen.getByTestId("view-resources")).toBeTruthy();
    expect(screen.queryByTestId("view-members")).toBeNull();
    expect(memberLeaderboard).not.toHaveBeenCalled();
  });
});
