// @vitest-environment jsdom
/**
 * CommunityMemberTabs · Roadmap tab gated by the org's roadmapEnabled prop
 * (Settings → Features master toggle, piggybacked on the community-view
 * page's existing prisma read — see app/community-view/[communityId]/page.tsx).
 *
 * Contract:
 *   - roadmapEnabled=false → the Roadmap tab button does not render at all
 *     (not just disabled/greyed).
 *   - roadmapEnabled=false + `?tab=roadmap` deep-link → falls back to
 *     Members (the same fallback as any unrecognized tab id), never opens a
 *     disabled/empty Roadmap pane.
 *   - roadmapEnabled=true (or the prop omitted, default true) → Roadmap tab
 *     present and openable (regression guard).
 *
 * Every OTHER tab view is mocked to a lightweight stand-in — this suite
 * verifies tab-bar composition and routing, not the tab contents.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockSearchParamsGet = vi.hoisted(() => vi.fn(() => null as string | null));
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: mockSearchParamsGet }),
}));

vi.mock("@/app/community-view/[communityId]/MemberLeaderboardClient", () => ({
  MemberLeaderboardClient: () => <div data-testid="members-view" />,
}));
vi.mock("@/components/community/MemberCourseView", () => ({
  MemberCourseView: () => <div data-testid="course-view" />,
}));
vi.mock("@/components/community/MemberRoadmapView", () => ({
  MemberRoadmapView: () => <div data-testid="roadmap-view" />,
}));
vi.mock("@/components/community/MemberTodoView", () => ({
  MemberTodoView: () => <div data-testid="todos-view" />,
}));
vi.mock("@/components/community/MemberWeeklyGoalsView", () => ({
  MemberWeeklyGoalsView: () => <div data-testid="weekly-goals-view" />,
}));

import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";

describe("CommunityMemberTabs · roadmapEnabled gating", () => {
  it("roadmapEnabled=false: the Roadmap tab button does not render", () => {
    mockSearchParamsGet.mockReturnValue(null);
    render(<CommunityMemberTabs communityId="c1" roadmapEnabled={false} />);

    expect(screen.queryByRole("button", { name: /roadmap/i })).toBeNull();
    // The other tabs are unaffected.
    expect(screen.getByRole("button", { name: /members/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /course/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /to-dos/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /weekly goals/i })).toBeTruthy();
  });

  it("roadmapEnabled=false + ?tab=roadmap deep-link: falls back to Members, not a disabled Roadmap pane", () => {
    mockSearchParamsGet.mockReturnValue("roadmap");
    render(<CommunityMemberTabs communityId="c1" roadmapEnabled={false} />);

    expect(screen.getByTestId("members-view")).toBeTruthy();
    expect(screen.queryByTestId("roadmap-view")).toBeNull();
    expect(screen.queryByRole("button", { name: /roadmap/i })).toBeNull();
  });

  it("roadmapEnabled=true: Roadmap tab is present and opens the roadmap view (regression)", async () => {
    mockSearchParamsGet.mockReturnValue(null);
    const user = userEvent.setup();
    render(<CommunityMemberTabs communityId="c1" roadmapEnabled={true} />);

    const roadmapTab = screen.getByRole("button", { name: /roadmap/i });
    expect(roadmapTab).toBeTruthy();
    await user.click(roadmapTab);
    expect(screen.getByTestId("roadmap-view")).toBeTruthy();
  });

  it("roadmapEnabled omitted (prop default): behaves as enabled — Roadmap tab present (regression for existing callers)", () => {
    mockSearchParamsGet.mockReturnValue(null);
    render(<CommunityMemberTabs communityId="c1" />);

    expect(screen.getByRole("button", { name: /roadmap/i })).toBeTruthy();
  });

  it("roadmapEnabled=true + ?tab=roadmap deep-link: opens the Roadmap tab directly (regression for the existing deep-link)", () => {
    mockSearchParamsGet.mockReturnValue("roadmap");
    render(<CommunityMemberTabs communityId="c1" roadmapEnabled={true} />);

    expect(screen.getByTestId("roadmap-view")).toBeTruthy();
  });
});
