/**
 * GET /api/creator/finances-access answers with /finances's own guard
 * decision (`creatorNavAccess`), never a second rule.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.fn();
const mockResolveActingUserId = vi.fn();
const mockRoadmap = vi.fn();
const mockEditorHome = vi.fn();
const mockIsNavUnlocked = vi.fn();
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession: () => mockGetServerSession() }));
vi.mock("@/lib/community/acting-user", () => ({ resolveActingUserId: () => mockResolveActingUserId() }));
vi.mock("@/lib/creator/onboarding-roadmap", () => ({ getCreatorOnboardingRoadmap: () => mockRoadmap() }));
vi.mock("@/lib/creator/onboarding-access", () => ({ editorOnlyOnboardingHome: () => mockEditorHome() }));
vi.mock("@/lib/creator/onboarding-roadmap-shared", async (orig) => ({
  ...(await orig<typeof import("@/lib/creator/onboarding-roadmap-shared")>()),
  isNavUnlocked: (...a: unknown[]) => mockIsNavUnlocked(...a),
}));

import { GET } from "@/app/api/creator/finances-access/route";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetServerSession.mockResolvedValue({ user: { id: "u1", role: "CREATOR" } });
  mockResolveActingUserId.mockResolvedValue({ actingUserId: "u1", impersonating: false, error: null });
  mockEditorHome.mockResolvedValue(null);
  mockRoadmap.mockResolvedValue({ steps: [], navRules: [] });
});

describe("GET /api/creator/finances-access", () => {
  it("is open when the /finances nav rule is met", async () => {
    mockIsNavUnlocked.mockReturnValue(true);
    const res = await GET();
    expect(await res.json()).toEqual({ open: true });
    expect(mockIsNavUnlocked.mock.calls[0][0]).toBe("/finances");
  });

  it("is closed when /finances would redirect to the roadmap", async () => {
    mockIsNavUnlocked.mockReturnValue(false);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ open: false });
  });

  it("is open under read-only View as, like the Finances layout", async () => {
    mockResolveActingUserId.mockResolvedValue({ actingUserId: "c9", impersonating: true, error: null });
    const res = await GET();
    expect(await res.json()).toEqual({ open: true });
    expect(mockRoadmap).not.toHaveBeenCalled();
  });

  it("401s without a session", async () => {
    mockGetServerSession.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
  });
});
