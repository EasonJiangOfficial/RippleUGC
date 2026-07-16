// @vitest-environment jsdom
/**
 * CommunityMemberTabs · the Opportunities tab is gated on the SSR-validated
 * opportunitiesEnabled flag, and a disabled `?tab=opportunities` deep-link is
 * reset to the default Members tab (plan §3.5 / CR-14).
 *
 *   - opportunitiesEnabled=false → no Opportunities tab button; a
 *     `?tab=opportunities` deep-link falls back to Members (never renders a
 *     disabled tab, never mounts MemberOpportunitiesView).
 *   - opportunitiesEnabled=true  → the Opportunities tab is present and a
 *     `?tab=opportunities` deep-link opens MemberOpportunitiesView.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const searchParams = { tab: null as string | null };
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: (k: string) => (k === "tab" ? searchParams.tab : null) }),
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

describe("CommunityMemberTabs · Opportunities tab gating", () => {
  it("flag OFF: no Opportunities tab button is rendered", () => {
    searchParams.tab = null;
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={false} />);
    expect(screen.queryByRole("button", { name: /opportunities/i })).toBeNull();
    // Members is the default tab body.
    expect(screen.getByTestId("view-members")).toBeTruthy();
  });

  it("flag OFF + `?tab=opportunities` deep-link: RESET to Members (no disabled tab, no MemberOpportunitiesView)", () => {
    searchParams.tab = "opportunities";
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={false} />);
    expect(screen.getByTestId("view-members")).toBeTruthy();
    expect(screen.queryByTestId("view-opportunities")).toBeNull();
    expect(screen.queryByRole("button", { name: /opportunities/i })).toBeNull();
  });

  it("flag ON: the Opportunities tab button is present", () => {
    searchParams.tab = null;
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={true} />);
    expect(screen.getByRole("button", { name: /opportunities/i })).toBeTruthy();
    // Still defaults to Members with no tab param.
    expect(screen.getByTestId("view-members")).toBeTruthy();
  });

  it("flag ON + `?tab=opportunities` deep-link: opens MemberOpportunitiesView", () => {
    searchParams.tab = "opportunities";
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={true} />);
    expect(screen.getByTestId("view-opportunities")).toBeTruthy();
    expect(screen.queryByTestId("view-members")).toBeNull();
  });

  it("a normal `?tab=roadmap` deep-link still works regardless of the flag", () => {
    searchParams.tab = "roadmap";
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled={false} />);
    expect(screen.getByTestId("view-roadmap")).toBeTruthy();
  });
});
