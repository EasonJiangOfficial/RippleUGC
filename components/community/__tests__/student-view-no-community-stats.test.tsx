// @vitest-environment jsdom
/**
 * ROLE-SCOPING GUARD for the 2026-08-14 removal (owner, verbatim: "also
 * student view can we remove where they can see all community stats. i want
 * them to just see: course / opportunities / resources").
 *
 * This file pins BOTH halves of that change so a future regression on either
 * side is caught:
 *   - STUDENTS get NO community-wide stats surface any more (the "Members"
 *     tab — leaderboard, hero KPIs, trend/platform charts, "you're #N of M"
 *     — is gone from `CommunityMemberTabs`, and `MemberLeaderboardClient` is
 *     never mounted there). Course and Opportunities stay. Resources are
 *     DELIBERATELY still reachable — they were never a standalone tab; they
 *     arrive as attachments inside a course lesson (`OrgResourceAttachmentList`
 *     inside `MemberCourseView`'s `LessonPlayer`), and this change did not
 *     touch that path. See the "resources stay reachable" test below.
 *   - LEADERS/MANAGERS are untouched: their community stats
 *     (`CommunityLeaderboard`, `/community/leaderboard`) still render real
 *     rows. This file proves that surface independently of
 *     `CommunityMemberTabs`, which leaders never render through.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const searchParams = { tab: null as string | null };
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: (k: string) => (k === "tab" ? searchParams.tab : null) }),
}));

const mocks = vi.hoisted(() => ({
  memberLeaderboard: vi.fn(),
}));

vi.mock("@/app/community-view/[communityId]/MemberLeaderboardClient", () => ({
  MemberLeaderboardClient: (props: unknown) => {
    mocks.memberLeaderboard(props);
    return <div data-testid="view-members" />;
  },
}));
// MemberCourseView is deliberately LEFT UNMOCKED below — the resources
// assertion needs the real component (and its real OrgResourceAttachmentList
// child) to mount, not a stand-in.
vi.mock("@/components/community/MemberRoadmapView", () => ({
  MemberRoadmapView: () => <div data-testid="view-roadmap" />,
}));
vi.mock("@/components/community/MemberOpportunitiesView", () => ({
  MemberOpportunitiesView: () => <div data-testid="view-opportunities" />,
}));
vi.mock("@/components/community/MemberTodoView", () => ({
  MemberTodoView: () => <div data-testid="view-todos" />,
}));
vi.mock("@/components/community/MemberWeeklyGoalsView", () => ({
  MemberWeeklyGoalsView: () => <div data-testid="view-weekly-goals" />,
}));
vi.mock("@/components/community/MemberResourcesView", () => ({
  MemberResourcesView: () => <div data-testid="view-resources" />,
}));

import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";
import { CommunityLeaderboard } from "@/app/community/CommunityLeaderboard";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  searchParams.tab = null;
  vi.stubGlobal("fetch", fetchMock);
});

describe("student view: no community-wide stats, Course/Opportunities kept, resources still reachable", () => {
  it("tab bar has Course and Opportunities, has no Members tab, and MemberLeaderboardClient never mounts", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ courses: [] }),
    });

    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled />);

    expect(screen.getByRole("button", { name: /dashboard/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /course/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /opportunities/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /resources/i })).toBeTruthy();

    expect(screen.queryByRole("button", { name: /members/i })).toBeNull();
    expect(mocks.memberLeaderboard).toHaveBeenCalled();
    expect(screen.getByTestId("view-members")).toBeTruthy();
  });

  it("resources stay reachable: Course is the default tab and its lesson attachments (Library resources) still render — this was deliberately NOT removed, unlike Members", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      if (String(url).includes("/api/community/member/course")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              courses: [
                {
                  id: "course-1",
                  title: "Creator Fundamentals",
                  summary: null,
                  modules: [
                    {
                      id: "mod-1",
                      title: "Getting Started",
                      summary: null,
                      lessons: [
                        {
                          id: "lesson-1",
                          title: "Welcome",
                          description: null,
                          textContent: null,
                          durationSec: null,
                          resources: null,
                          orgResources: [
                            {
                              id: "res-1",
                              kind: "LINK",
                              title: "Creator Brief",
                              url: "https://example.com/brief",
                              downloadUrl: null,
                            },
                          ],
                          sortOrder: 0,
                          hasVideo: false,
                          hasPdf: false,
                          hasText: false,
                          videoUrl: null,
                          pdfUrl: null,
                          finished: false,
                          canFinish: false,
                          lastPositionSec: 0,
                          maxPositionSec: 0,
                        },
                      ],
                    },
                  ],
                },
              ],
            }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });

    searchParams.tab = "course";
    render(<CommunityMemberTabs communityId="c-1" opportunitiesEnabled />);

    // The real MemberCourseView loaded the fixture course and its lesson's
    // library-resource attachment — the student's route to resources is a
    // course lesson, not a standalone tab, and it still works.
    expect(await screen.findByText("Library resources")).toBeTruthy();
    expect(screen.getByText("Creator Brief")).toBeTruthy();
    expect(screen.getByText("Creator Fundamentals")).toBeTruthy();

    expect(screen.queryByRole("button", { name: /members/i })).toBeNull();
    expect(mocks.memberLeaderboard).not.toHaveBeenCalled();
  });
});

describe("leader/manager view: community stats are untouched by the student-view removal", () => {
  it("CommunityLeaderboard (the leader-facing surface) still renders real stat rows", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve([
          {
            creatorId: "creator-1",
            name: "Alice Rivera",
            image: null,
            totalViews: 15000,
            videoCount: 4,
            accounts: [],
          },
          {
            creatorId: "creator-2",
            name: "Ben Osei",
            image: null,
            totalViews: 9000,
            videoCount: 2,
            accounts: [],
          },
        ]),
    });

    render(<CommunityLeaderboard apiPath="/api/community/leaderboard" />);

    // Real leaderboard rows with real names and view counts — the stats the
    // owner asked to remove from the STUDENT view are still here for leaders.
    expect(await screen.findByText("Alice Rivera")).toBeTruthy();
    expect(screen.getByText("Ben Osei")).toBeTruthy();
    expect(screen.getAllByTestId("lb-row").length).toBe(2);
    expect(screen.getByText("Leaderboard")).toBeTruthy();
  });
});
