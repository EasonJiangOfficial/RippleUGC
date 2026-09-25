import { describe, it, expect, vi, beforeEach } from "vitest";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const mockRedirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
const mockGetServerSession = vi.fn();
const mockResolveActingUserId = vi.fn();
const mockGetCreatorOnboardingRoadmap = vi.fn();
const mockEditorHome = vi.fn();
vi.mock("@/lib/creator/onboarding-access", () => ({ editorOnlyOnboardingHome: () => mockEditorHome() }));

vi.mock("next/navigation", () => ({ redirect: (url: string) => mockRedirect(url) }));
vi.mock("next-auth", () => ({ getServerSession: () => mockGetServerSession() }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: () => mockResolveActingUserId(),
}));
vi.mock("@/lib/creator/onboarding-roadmap", () => ({
  getCreatorOnboardingRoadmap: () => mockGetCreatorOnboardingRoadmap(),
}));

import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";
import {
  buildCreatorOnboardingRoadmap,
  navLockStep,
  CREATOR_ROADMAP_PATH,
  CREATOR_UNGATEABLE_PATHS,
} from "@/lib/creator/onboarding-roadmap-shared";

describe("redirectIfCreatorNavLocked", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEditorHome.mockResolvedValue(null);
    mockGetServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR", isCoachingAccount: false },
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "u1",
      impersonating: false,
      error: null,
    });
  });

  it("redirects unauthenticated users to /login", async () => {
    mockGetServerSession.mockResolvedValue(null);
    await expect(redirectIfCreatorNavLocked("/finances")).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  it("skips gate for brand users", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "b1", role: "BRAND" } });
    await expect(redirectIfCreatorNavLocked("/finances")).resolves.toBeUndefined();
    expect(mockGetCreatorOnboardingRoadmap).not.toHaveBeenCalled();
  });

  it("skips gate for coaching accounts", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "coach-1", role: "CREATOR", isCoachingAccount: true },
    });
    await expect(redirectIfCreatorNavLocked("/finances")).resolves.toBeUndefined();
    expect(mockGetCreatorOnboardingRoadmap).not.toHaveBeenCalled();
    expect(mockResolveActingUserId).not.toHaveBeenCalled();
  });

  it("skips gate while impersonating", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "creator-1",
      impersonating: true,
      error: null,
    });
    await expect(redirectIfCreatorNavLocked("/finances")).resolves.toBeUndefined();
    expect(mockGetCreatorOnboardingRoadmap).not.toHaveBeenCalled();
  });

  it.each(["EDITOR", "HEAD_EDITOR"])("skips creator navigation locks for a current %s seat", async role => {
    mockEditorHome.mockResolvedValue("/editor");
    mockGetServerSession.mockResolvedValue({ user: { id: "u1", role: "CREATOR", teamMemberships: [{ role }] } });
    await expect(redirectIfCreatorNavLocked("/finances")).resolves.toBeUndefined();
    expect(mockGetCreatorOnboardingRoadmap).not.toHaveBeenCalled();
  });

  it("redirects a locked route to the ROADMAP PAGE, not to a step href", async () => {
    // ⛔ RE-EXPRESSED 2026-08-26. Was `NEXT_REDIRECT:/campaigns` — the
    // `nextStep.href` rule. SURVIVING PROPERTY, and it is the one that
    // mattered: a creator bounced off a locked route lands somewhere they can
    // actually OPEN. `nextStep.href` achieved that by argument (the earliest
    // actionable step happens not to be gated); `CREATOR_ROADMAP_PATH` achieves
    // it by construction (it is in `CREATOR_UNGATEABLE_PATHS`). The old
    // destination is still reachable — from the roadmap page's own CTA.
    const roadmap = buildCreatorOnboardingRoadmap({
      campaignCount: 0,
      driveLinked: false,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: false,
    });
    mockGetCreatorOnboardingRoadmap.mockResolvedValue(roadmap);
    await expect(redirectIfCreatorNavLocked("/finances")).rejects.toThrow(
      `NEXT_REDIRECT:${CREATOR_ROADMAP_PATH}`,
    );
    expect(CREATOR_UNGATEABLE_PATHS).toContain(CREATOR_ROADMAP_PATH);
  });

  it("allows unlocked nav", async () => {
    const roadmap = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      requiresDrive: true,
    });
    mockGetCreatorOnboardingRoadmap.mockResolvedValue(roadmap);
    await expect(redirectIfCreatorNavLocked("/finances")).resolves.toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("still redirects to the roadmap when nav is locked and nextStep is null", async () => {
    // Was `/dashboard` — the old `?? "/dashboard"` fallback for a roadmap with
    // nothing outstanding. SURVIVING PROPERTY: a locked route with no next step
    // still redirects somewhere, and never throws or falls through. The
    // destination no longer needs a fallback at all, because it is a constant.
    mockGetCreatorOnboardingRoadmap.mockResolvedValue({
      // ⛳ accountCount 1 → 0. /referrals waited on the deleted "plan" step and
      // was locked here by `plannedPostCount: 0`; owner 2026-08-27 (*"open
      // planner shouldnt even be a step"*) repointed it at "accounts", so the
      // account is what must be withheld to keep the route genuinely LOCKED.
      // Without this the case asserted a redirect on an unlocked route.
      ...buildCreatorOnboardingRoadmap({
        campaignCount: 1,
        driveLinked: true,
        accountCount: 0,
        plannedPostCount: 0,
        publishedPostCount: 0,
        requiresDrive: true,
      }),
      nextStep: null,
    });
    await expect(redirectIfCreatorNavLocked("/referrals")).rejects.toThrow(
      `NEXT_REDIRECT:${CREATOR_ROADMAP_PATH}`,
    );
  });

  it("redirects to /login when session user has no id", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { role: "CREATOR", isCoachingAccount: false },
    });
    await expect(redirectIfCreatorNavLocked("/finances")).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  it("redirects to /login when acting-user resolution fails", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: null,
      impersonating: false,
      error: "unauthorized",
    });
    await expect(redirectIfCreatorNavLocked("/finances")).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  it.each([
    // Keyed on the accounts MODAL path — the /accounts route is gone (D5).
    [ACCOUNTS_SURFACE_PATH, "campaign"],
    ["/finances", "accounts"],
    ["/inspiration", "accounts"],
    // ⛳ /tools, /referrals and /video-feedback MOVED from "plan" to "accounts"
    // on 2026-08-27 — the owner deleted that step (*"open planner shouldnt even
    // be a step"*) and NAV_RULES repointed them at the surviving prerequisite.
    ["/tools", "accounts"],
    // ⛳ /dashboard/portfolio MOVED from "campaign" to "accounts" — owner
    // 2026-08-27: *"portoflio should be gated until connect accounts is done"*.
    ["/dashboard/portfolio", "accounts"],
    ["/referrals", "accounts"],
    ["/video-feedback", "accounts"],
    // ⬅️ /inspiration and /dashboard moved from "plan" to "accounts" FIRST
    // (owner 2026-08-26). The table now names the step that actually blocks.
    ["/dashboard", "accounts"],
  ] as const)("redirects locked $href to the roadmap page", async (href, blockedStep) => {
    const signals = {
      campaignCount: blockedStep === "campaign" ? 0 : 1,
      driveLinked: true,
      accountCount: blockedStep === "accounts" ? 0 : 1,
      // ⛳ No row is blocked at "plan" any more — the step is gone — so this is
      // a constant. Kept as a passed signal rather than deleted because the
      // builder still accepts it and a planner-having creator is the realistic
      // fixture for these routes.
      plannedPostCount: 1,
      // "publish" is never the blocked step in this table any more (every
      // route here is gated at "accounts" or earlier) — always mark it done so
      // nextStep resolves to the actual blockedStep, not publish.
      publishedPostCount: 1,
      requiresDrive: false,
    };
    const roadmap = buildCreatorOnboardingRoadmap(signals);
    mockGetCreatorOnboardingRoadmap.mockResolvedValue(roadmap);
    // The route really IS locked by `blockedStep` …
    expect(navLockStep(href, roadmap.steps, roadmap.navRules)?.id).toBe(blockedStep);
    // … and every one of them funnels to the SAME ungateable page. That single
    // destination is the point: it cannot itself be locked, whichever step is
    // blocking. (Was `roadmap.nextStep?.href`, which varied per row.)
    await expect(redirectIfCreatorNavLocked(href)).rejects.toThrow(
      `NEXT_REDIRECT:${CREATOR_ROADMAP_PATH}`,
    );
  });
});

describe("the 2026-08-08 gates and the redirect destination", () => {
  /**
   * These pin two decisions that are easy to "improve" into a bug.
   */
  beforeEach(() => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR", isCoachingAccount: false },
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "u1",
      impersonating: false,
      error: null,
    });
  });

  it("the destination is the EARLIEST outstanding step, never the blocking one", () => {
    // Regression guard with teeth: the step that blocks /finances is
    // "accounts", whose href is the accounts MODAL — itself gated on the
    // campaign step. Redirecting there would bounce a campaign-less creator
    // onto a SECOND locked surface. nextStep is the only destination that is
    // guaranteed to be actionable.
    const roadmap = buildCreatorOnboardingRoadmap({
      campaignCount: 0,
      driveLinked: false,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: false,
    });
    const blockingStep = roadmap.steps.find((s) => s.id === "accounts");
    expect(blockingStep?.href).toBe(ACCOUNTS_SURFACE_PATH);
    // The destination is NOT that href: it is the EARLIEST outstanding step
    // (campaign), never the blocking one (accounts). The campaign step's href
    // moved to the Auto Poster's deals tab on 2026-08-27; the property that
    // matters here is WHICH step wins, not what its href happens to be.
    expect(roadmap.nextStep?.id).toBe("campaign");
    expect(roadmap.nextStep?.href).not.toBe(ACCOUNTS_SURFACE_PATH);
  });

  it("a PARTNER-CALL-held creator is not redirected off any gated ROUTE (only the modal locks)", async () => {
    // The partner call gates the accounts MODAL, which has no route and no
    // layout guard — so this server guard must never bounce anyone for it.
    // Every gated route stays reachable for a creator whose only outstanding
    // step is the call.
    const roadmap = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      requiresDrive: true,
      partnerCallRequired: true,
      partnerCallSatisfied: false,
    });
    mockGetCreatorOnboardingRoadmap.mockResolvedValue(roadmap);

    for (const href of ["/finances", "/tools", "/inspiration", "/dashboard", "/referrals"]) {
      mockRedirect.mockClear();
      await expect(redirectIfCreatorNavLocked(href)).resolves.toBeUndefined();
      expect(mockRedirect, href).not.toHaveBeenCalled();
    }
  });

  it("an UNLINKED-Discord creator is not redirected off any gated route either", async () => {
    const roadmap = buildCreatorOnboardingRoadmap({
      campaignCount: 1,
      driveLinked: true,
      accountCount: 1,
      plannedPostCount: 1,
      publishedPostCount: 1,
      requiresDrive: true,
      discordJoinConfigured: true,
      discordJoined: false,
    });
    mockGetCreatorOnboardingRoadmap.mockResolvedValue(roadmap);

    for (const href of ["/finances", "/tools", "/inspiration", "/dashboard", "/referrals"]) {
      mockRedirect.mockClear();
      await expect(redirectIfCreatorNavLocked(href)).resolves.toBeUndefined();
      expect(mockRedirect, href).not.toHaveBeenCalled();
    }
  });
});
