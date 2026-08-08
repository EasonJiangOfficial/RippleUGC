import { describe, it, expect, vi, beforeEach } from "vitest";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

const mockRedirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
const mockGetServerSession = vi.fn();
const mockResolveActingUserId = vi.fn();
const mockGetCreatorOnboardingRoadmap = vi.fn();

vi.mock("next/navigation", () => ({ redirect: (url: string) => mockRedirect(url) }));
vi.mock("next-auth", () => ({ getServerSession: () => mockGetServerSession() }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: () => mockResolveActingUserId(),
}));
vi.mock("@/lib/creator/onboarding-roadmap", () => ({
  getCreatorOnboardingRoadmap: () => mockGetCreatorOnboardingRoadmap(),
}));

import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";
import { buildCreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";

describe("redirectIfCreatorNavLocked", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

  it("redirects to next step when nav is locked", async () => {
    const roadmap = buildCreatorOnboardingRoadmap({
      campaignCount: 0,
      driveLinked: false,
      accountCount: 0,
      plannedPostCount: 0,
      publishedPostCount: 0,
      requiresDrive: false,
    });
    mockGetCreatorOnboardingRoadmap.mockResolvedValue(roadmap);
    await expect(redirectIfCreatorNavLocked("/finances")).rejects.toThrow("NEXT_REDIRECT:/campaigns");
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

  it("redirects to /dashboard when nav is locked and nextStep is null", async () => {
    mockGetCreatorOnboardingRoadmap.mockResolvedValue({
      ...buildCreatorOnboardingRoadmap({
        campaignCount: 1,
        driveLinked: true,
        accountCount: 1,
        plannedPostCount: 0,
        publishedPostCount: 0,
        requiresDrive: true,
      }),
      nextStep: null,
    });
    await expect(redirectIfCreatorNavLocked("/dashboard/portfolio")).rejects.toThrow(
      "NEXT_REDIRECT:/dashboard",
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
    ["/inspiration", "plan"],
    ["/tools", "plan"],
    ["/dashboard/portfolio", "plan"],
    ["/referrals", "plan"],
    ["/video-feedback", "plan"],
  ] as const)("redirects locked $href to the next onboarding step", async (href, blockedStep) => {
    const signals = {
      campaignCount: blockedStep === "campaign" ? 0 : 1,
      driveLinked: true,
      accountCount: blockedStep === "accounts" ? 0 : 1,
      plannedPostCount: blockedStep === "plan" ? 0 : 1,
      // "publish" is never the blocked step in this table any more (every
      // route here is gated at "plan" or earlier) — always mark it done so
      // nextStep resolves to the actual blockedStep, not publish.
      publishedPostCount: 1,
      requiresDrive: false,
    };
    const roadmap = buildCreatorOnboardingRoadmap(signals);
    mockGetCreatorOnboardingRoadmap.mockResolvedValue(roadmap);
    await expect(redirectIfCreatorNavLocked(href)).rejects.toThrow(
      `NEXT_REDIRECT:${roadmap.nextStep?.href}`,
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
    // The destination is NOT that href.
    expect(roadmap.nextStep?.href).toBe("/campaigns");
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
      discordLinkConfigured: true,
      discordLinked: false,
    });
    mockGetCreatorOnboardingRoadmap.mockResolvedValue(roadmap);

    for (const href of ["/finances", "/tools", "/inspiration", "/dashboard", "/referrals"]) {
      mockRedirect.mockClear();
      await expect(redirectIfCreatorNavLocked(href)).resolves.toBeUndefined();
      expect(mockRedirect, href).not.toHaveBeenCalled();
    }
  });
});
