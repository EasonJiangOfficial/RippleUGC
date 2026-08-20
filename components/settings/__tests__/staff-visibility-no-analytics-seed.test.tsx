// @vitest-environment jsdom
/**
 * REGRESSION (HIGH): a Save on "What people see" must not hide the OWNER's own
 * analytics.
 *
 * `hydrateStaff` used to seed `cardsByRole.<role> = {"analytics"}` whenever
 * `showMemberCommunityAnalytics` was false and no `staff:<role>:card:*` key
 * existed yet. An owner who pressed Save without ever touching the Analytics
 * toggle then persisted `staff:manager:card:analytics` — and because owners and
 * managers are now ONE group, `applyStaffDashboardCardHides` mapped the owner
 * into it and stripped totals, trend charts, own-stats and the peer leaderboard
 * off their OWN leader dashboard. `showMemberCommunityAnalytics` is
 * member-facing (see resolveHiddenDashboardCards), never staff-facing — the
 * sibling ROADMAP seed was removed for exactly this reason.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemberDashboardVisibilityCard } from "../MemberDashboardVisibilityCard";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const ENDPOINT = "/api/community/settings";

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function bodyOf(init?: RequestInit): Record<string, unknown> {
  return init?.body ? JSON.parse(init.body as string) : {};
}

it("Save with analytics OFF writes NO staff card key (the owner keeps their own analytics)", async () => {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      return { ok: true, json: async () => bodyOf(init) };
    }
    return {
      ok: true,
      text: async () =>
        JSON.stringify({
          showMemberDashboardRoadmap: true,
          showMemberDashboardTodos: true,
          // The member-facing analytics switch is OFF — the seeding trigger.
          showMemberCommunityAnalytics: false,
          // Nobody has ever used the Team members tab on this org.
          hiddenNavItems: [],
        }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);

  // `embedded` is how the "Team members" tab mounts this card — the mount that
  // owns the `staff:*` keys.
  render(<MemberDashboardVisibilityCard endpoint={ENDPOINT} embedded />);
  const save = await screen.findByRole("button", { name: /save/i });
  await waitFor(() => expect(save).not.toBeDisabled());

  // Save WITHOUT touching any toggle — the owner's exact action.
  await userEvent.click(save);

  await waitFor(() => {
    const patch = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit | undefined)?.method === "PATCH",
    );
    expect(patch).toBeTruthy();
    const sent = bodyOf(patch![1] as RequestInit);
    const hidden = (sent.hiddenNavItems ?? []) as string[];
    // The exact key that took the owner's dashboard apart.
    expect(hidden).not.toContain("staff:manager:card:analytics");
    // And no staff card key for ANY role got invented from a member column.
    expect(hidden.filter((k) => k.includes(":card:"))).toEqual([]);
  });
});
