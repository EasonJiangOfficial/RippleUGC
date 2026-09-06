// @vitest-environment jsdom
/**
 * Settings · Setup Guide — THE VIDEOS' PERMANENT HOME.
 *
 * Owner, 2026-09-06, against a screenshot of a 100%-complete Onboarding page:
 * *"You should be able to dismiss it. This page should not stay there. Videos
 * will always be in settings."*
 *
 * The third sentence is a promise the completion card on /roadmap now makes BY
 * NAME ("your videos stay in Settings -> Setup Guide"), so this row is the other
 * half of that sentence. Two properties, and both are the ruling:
 *
 *  1. IT IS ALWAYS THERE. "Always in settings" is not "appears once you have
 *     used the dismiss button" — a creator reads the promise on /roadmap BEFORE
 *     pressing anything, and a door that is not there yet is not a promise kept.
 *  2. IT DOES NOT CLEAR THE STAMP. Re-watching a video is not a request to put
 *     the Onboarding row back in the nav; that is the "Bring back" row below it.
 *     Conflating them would re-add a row the creator removed every single time
 *     they wanted to see a video.
 *
 * ⛳ WHY A LINK AND NOT A PLAYER. The lessons live on the roadmap's step rows
 * (`CreatorStepVideo` / `CreatorStepMediaBlock`) and their play URLs are minted
 * per request by `GET /api/creator/onboarding-roadmap/steps/[stepId]/video/play`,
 * which refuses a LOCKED step. Re-hosting players here would be a second
 * consumer of that route and a second copy of the lock rule. `/roadmap` renders
 * for a dismissed creator on purpose (`creatorRoadmapHidden` hides the NAV ROW,
 * never the page), which is what makes one link enough.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const routerPush = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: routerPush }) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ update: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));
vi.mock("@/lib/theme-context", () => ({
  useTheme: () => ({ theme: "light", toggle: vi.fn() }),
}));
// Heavy siblings stubbed to markers — this file is about ONE card.
vi.mock("@/components/settings/PasswordSection", () => ({
  PasswordSection: () => <div />,
}));
vi.mock("@/components/settings/EmailNotificationsCard", () => ({
  EmailNotificationsCard: () => <div />,
}));
vi.mock("@/components/settings/MyDashboardVisibilityCard", () => ({
  MyDashboardVisibilityCard: () => <div />,
}));
vi.mock("@/components/creator/ConnectPayoutsCard", () => ({
  ConnectPayoutsCard: () => <div />,
}));

import { CreatorSettingsSections } from "@/components/settings/CreatorSettingsSections";
import { CREATOR_ROADMAP_PATH } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * ⚠️ `text()`, NOT JUST `json()`. The component parses through
 * `lib/safe-json.ts`, which reads `res.text()`. A mock with only `json()` makes
 * `profile` stay null and every assertion silently read the pre-fetch fallback.
 */
function ok(body: unknown): Response {
  const text = JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    text: async () => text,
    json: async () => JSON.parse(text),
  } as Response;
}

const patches: unknown[] = [];

async function renderWith(profile: Record<string, unknown>) {
  patches.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "PATCH") {
        patches.push(JSON.parse(String(init.body)));
        return ok({});
      }
      if (url.startsWith("/api/user/profile")) {
        return ok({
          id: "u1",
          name: "Creator",
          email: "c@example.com",
          image: null,
          role: "CREATOR",
          plan: "MAX",
          effectivePlan: "MAX",
          softwareFeaturesAvailable: true,
          createdAt: "2026-01-01T00:00:00Z",
          creatorHeadline: null,
          creatorBio: null,
          marketplaceAbout: null,
          emailOnPostSuccess: true,
          emailOnPostFailure: true,
          emailOnPostReminder: true,
          emailOnCreatorAlerts: true,
          emailOnPerformance: true,
          hideDashboardRoadmap: false,
          hideDashboardTodos: false,
          _count: { connectedAccounts: 0, scheduledPosts: 0, campaigns: 0 },
          ...profile,
        });
      }
      return ok([]);
    }),
  );
  render(<CreatorSettingsSections />);
  await screen.findByTestId("settings-onboarding-videos");
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Settings -> Setup Guide -> the onboarding videos", () => {
  it("is offered to a creator who has NOT put onboarding away", async () => {
    await renderWith({ roadmapDismissedAt: null });
    // The promise the /roadmap completion card makes is readable here before
    // the creator has dismissed anything.
    expect(screen.getByTestId("settings-onboarding-videos")).toBeTruthy();
    // …and the undo is NOT, because nothing has been put away yet.
    expect(screen.queryByRole("button", { name: /bring back/i })).toBeNull();
  });

  it("is still offered once they have, and opens the roadmap WITHOUT un-dismissing it", async () => {
    await renderWith({ roadmapDismissedAt: "2026-09-06T00:00:00Z" });
    await userEvent.click(screen.getByTestId("settings-onboarding-videos"));

    await waitFor(() => expect(routerPush).toHaveBeenCalledWith(CREATOR_ROADMAP_PATH));
    // ⛔ THE STAMP IS UNTOUCHED. If this button also cleared it, watching one
    // video would put the Onboarding nav row back every time.
    expect(patches).toEqual([]);
  });

  it("the SEPARATE 'Bring back' row is what clears the stamp", async () => {
    await renderWith({ roadmapDismissedAt: "2026-09-06T00:00:00Z" });
    await userEvent.click(screen.getByRole("button", { name: /bring back/i }));
    await waitFor(() => expect(patches).toEqual([{ roadmapDismissed: false }]));
  });
});
