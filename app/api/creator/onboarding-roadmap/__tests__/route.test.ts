/**
 * GET /api/creator/onboarding-roadmap — acting-user resolution.
 *
 * The roadmap feeds the creator dashboard's onboarding gate (`focusMode`). Under
 * a read-only "View as" the leader must see the IMPERSONATED creator's roadmap,
 * not their own (empty) org roadmap — otherwise the gate hides the real
 * dashboard. This route therefore resolves the acting creator via
 * `resolveActingUserId` (the same read-swap `/api/dashboard` uses), which is
 * BYTE-IDENTICAL to `requireSession` off-impersonation (actingUserId === session
 * user id) and returns the impersonated creator under a valid live claim.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (sessionUserId?: string) =>
    mockResolveActingUserId(sessionUserId),
}));

const mockGetCreatorOnboardingRoadmap = vi.hoisted(() => vi.fn());
const mockEditorHome = vi.hoisted(() => vi.fn());
vi.mock("@/lib/creator/onboarding-access", () => ({ editorOnlyOnboardingHome: mockEditorHome }));
vi.mock("@/lib/creator/onboarding-roadmap", () => ({
  getCreatorOnboardingRoadmap: (userId: string) =>
    mockGetCreatorOnboardingRoadmap(userId),
}));

import { GET } from "@/app/api/creator/onboarding-roadmap/route";
import { NextResponse } from "next/server";

const SESSION_USER = "leader-session-user";
const CREATOR = "impersonated-creator";

const ROADMAP = {
  steps: [],
  trail: [],
  done: 1,
  total: 5,
  pct: 20,
  nextStep: null,
  focusMode: true,
  requiresDrive: false,
  driveLinked: false,
  effectivePlan: "FREE" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCreatorOnboardingRoadmap.mockResolvedValue(ROADMAP);
  mockEditorHome.mockResolvedValue(null);
});

describe("GET /api/creator/onboarding-roadmap — acting-user lane", () => {
  it("denies a fresh editor seat even when creator access and stale claims admit the request", async () => {
    mockResolveActingUserId.mockResolvedValue({ actingUserId: SESSION_USER, sessionUserId: SESSION_USER, impersonating: false, error: null });
    mockEditorHome.mockResolvedValue("/editor");
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mockGetCreatorOnboardingRoadmap).not.toHaveBeenCalled();
  });
  it("off-impersonation: serves the SESSION user's roadmap (actingUserId === session id)", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: SESSION_USER,
      sessionUserId: SESSION_USER,
      impersonating: false,
      error: null,
    });

    const res = await GET();
    expect(res.status).toBe(200);
    expect(mockGetCreatorOnboardingRoadmap).toHaveBeenCalledTimes(1);
    expect(mockGetCreatorOnboardingRoadmap).toHaveBeenCalledWith(SESSION_USER);
    await expect(res.json()).resolves.toMatchObject({ focusMode: true, pct: 20 });
  });

  it("under a live View-as: serves the IMPERSONATED creator's roadmap, never the leader's", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: CREATOR,
      sessionUserId: SESSION_USER,
      impersonating: true,
      error: null,
    });

    const res = await GET();
    expect(res.status).toBe(200);
    // The leader's own session id must NOT be the one queried.
    expect(mockGetCreatorOnboardingRoadmap).toHaveBeenCalledWith(CREATOR);
    expect(mockGetCreatorOnboardingRoadmap).not.toHaveBeenCalledWith(SESSION_USER);
  });

  it("propagates the auth error from resolveActingUserId (401) without loading a roadmap", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: null,
      sessionUserId: null,
      impersonating: false,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await GET();
    expect(res.status).toBe(401);
    expect(mockGetCreatorOnboardingRoadmap).not.toHaveBeenCalled();
  });
});
