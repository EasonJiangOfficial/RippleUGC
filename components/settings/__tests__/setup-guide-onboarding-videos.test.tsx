// @vitest-environment jsdom
/**
 * Settings · Setup Guide — a link back to the one welcome video on /roadmap.
 *
 * Owner, 2026-09-06, against a screenshot of a 100%-complete Onboarding page:
 * *"You should be able to dismiss it. This page should not stay there. Videos
 * will always be in settings."* Owner, 2026-09-16: the videos became ONE
 * welcome video at the top of /roadmap, so this row is a "Watch video" link
 * there, not a player of its own.
 *
 * Two properties, and both are the ruling:
 *
 *  1. IT IS ALWAYS THERE. A door that only appears after you have used the
 *     dismiss button is not always.
 *  2. IT DOES NOT CLEAR THE STAMP. Re-watching is not a request to put the
 *     Onboarding row back in the nav; that is the "Bring back" row below it.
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

/**
 * ⚠️ WAIT FOR THE LOADED PAGE, NEVER FOR "Loading" TO GO. The loader is a
 * RippleLoader that prints "LOADING" in capitals, so `queryByText(/Loading/)`
 * was null from the first frame: the wait resolved before the profile fetch
 * did, and whether the next synchronous assertion saw the page depended on
 * React's commit racing RTL's setTimeout(0) drain. Under load it lost (the
 * HEAD_EDITOR case failed once in the full suite). The Profile card renders
 * only once loading is over, success or failure, so it is the signal.
 */
async function renderWith(profile: Record<string, unknown>, expectVideo = true) {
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
  if (expectVideo) await screen.findByTestId("settings-onboarding-videos");
  else await screen.findByText("Profile");
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Settings -> Setup Guide -> the onboarding videos", () => {
  it("does not reveal creator setup when the current profile cannot be verified", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, text: async () => "unavailable" })));
    render(<CreatorSettingsSections />);
    await screen.findByText("Profile");
    expect(screen.queryByText("Setup Guide")).toBeNull();
  });
  it.each(["EDITOR", "HEAD_EDITOR"])("hides creator setup for a current %s seat while keeping account settings", async role => {
    await renderWith({ isEditorStaff: true }, false);
    expect(screen.queryByTestId("settings-onboarding-videos")).toBeNull();
    expect(screen.queryByText("Setup Guide")).toBeNull();
    expect(screen.getByText("Profile")).toBeTruthy();
  });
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
