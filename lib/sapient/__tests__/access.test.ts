import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireSession = vi.fn();
const mockFindUnique = vi.fn();
const mockCount = vi.fn();
const mockEffectivePlan = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => mockFindUnique(a) },
    sapientScan: { count: (a: unknown) => mockCount(a) },
  },
}));
vi.mock("@/lib/plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan")>();
  return {
    ...actual,
    effectivePlan: (u: unknown) => mockEffectivePlan(u),
  };
});

async function load(flagOn: boolean) {
  vi.resetModules();
  process.env.SAPIENT_FEEDBACK_ENABLED = flagOn ? "true" : "false";
  return import("@/lib/sapient/access");
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockFindUnique.mockResolvedValue({ plan: "MAX", trialEndsAt: null, adminRole: null });
  mockEffectivePlan.mockReturnValue("MAX");
});

describe("requireSapientAccess", () => {
  it("404s when the flag is off, before any session/db work", async () => {
    const { requireSapientAccess } = await load(false);
    const r = await requireSapientAccess();
    expect(r.error?.status).toBe(404);
    expect(mockRequireSession).not.toHaveBeenCalled();
  });

  it("allows a MAX user", async () => {
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error).toBeNull();
    expect(r.userId).toBe("u1");
    expect(r.isAdmin).toBe(false);
  });

  it("allows an ADMIN regardless of billing plan", async () => {
    mockFindUnique.mockResolvedValue({ plan: "FREE", trialEndsAt: null, adminRole: "ADMIN" });
    mockEffectivePlan.mockReturnValue("FREE");
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error).toBeNull();
    expect(r.isAdmin).toBe(true);
  });

  it("403s a FREE/PRO user with an upgrade flag", async () => {
    mockFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null, adminRole: null });
    mockEffectivePlan.mockReturnValue("PRO");
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error?.status).toBe(403);
  });

  it("propagates an unauthenticated session error", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: { status: 401 },
    });
    const { requireSapientAccess } = await load(true);
    const r = await requireSapientAccess();
    expect(r.error).toEqual({ status: 401 });
  });
});

describe("monthlyScanCount", () => {
  it("counts non-failed scans since the start of the UTC month", async () => {
    mockCount.mockResolvedValue(3);
    const { monthlyScanCount } = await load(true);
    const n = await monthlyScanCount("u1");
    expect(n).toBe(3);
    const where = mockCount.mock.calls[0][0].where;
    expect(where.userId).toBe("u1");
    expect(where.status).toEqual({ not: "FAILED" });
    expect(where.createdAt.gte).toBeInstanceOf(Date);
    expect(where.createdAt.gte.getUTCDate()).toBe(1);
  });
});
