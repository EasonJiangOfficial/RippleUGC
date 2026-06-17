import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindUnique = vi.fn();
const mockUpdate = vi.fn();
const mockDeleteMany = vi.fn();
const mockJobCreate = vi.fn();
const mockJobUpdate = vi.fn();
const mockTx = vi.fn();
const mockEnqueue = vi.fn();
const mockDelete = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolio: { findUnique: (a: unknown) => mockFindUnique(a), update: (a: unknown) => mockUpdate(a) },
    portfolioAsset: { deleteMany: (a: unknown) => mockDeleteMany(a) },
    portfolioJob: { create: (a: unknown) => mockJobCreate(a), update: (a: unknown) => mockJobUpdate(a) },
    $transaction: (fn: (tx: unknown) => unknown) => mockTx(fn),
  },
}));
vi.mock("@/lib/portfolio/queue", () => ({
  enqueuePortfolioJob: (...a: unknown[]) => mockEnqueue(...a),
}));
vi.mock("@/lib/storage", () => ({
  deleteStorageObject: (...a: unknown[]) => mockDelete(...a),
}));
vi.mock("@/lib/portfolio/schema", () => ({ collectAssetRefs: () => [] }));

import { saveBriefAndRegenerate } from "@/lib/portfolio/edit-brief";

const brief = { email: "evil@x.com", preferredSlug: "evil-slug" } as never;

function setPortfolio(over: Record<string, unknown> = {}) {
  // outer fetch (full) then in-tx re-check ({status})
  mockFindUnique
    .mockResolvedValueOnce({
      id: "p1",
      status: "COMPLETE",
      email: "owner@real.com",
      slug: "acme",
      regenerationCount: 0,
      regenLimit: 5,
      assets: [],
      ...over,
    })
    .mockResolvedValueOnce({ status: over.status ?? "COMPLETE" });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockTx.mockImplementation(async (fn) => fn({
    portfolio: { findUnique: (a: unknown) => mockFindUnique(a), update: (a: unknown) => mockUpdate(a) },
    portfolioAsset: { deleteMany: (a: unknown) => mockDeleteMany(a) },
    portfolioJob: { create: (a: unknown) => mockJobCreate(a) },
  }));
  mockUpdate.mockResolvedValue({});
  mockDeleteMany.mockResolvedValue({ count: 0 });
  mockJobCreate.mockResolvedValue({ id: "job1" });
  mockJobUpdate.mockResolvedValue({});
  mockEnqueue.mockResolvedValue("bull1");
});

describe("saveBriefAndRegenerate", () => {
  it("404s when the portfolio is missing", async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    const r = await saveBriefAndRegenerate({ portfolioId: "p1", brief, feedback: null, unlimited: true });
    expect(r).toEqual({ ok: false, status: 404, error: "Not found" });
  });

  it("409s when a generation is in progress", async () => {
    mockFindUnique.mockResolvedValueOnce({ status: "GENERATING", email: "x", slug: "y", regenerationCount: 0, regenLimit: 5, assets: [] });
    const r = await saveBriefAndRegenerate({ portfolioId: "p1", brief, feedback: null, unlimited: false });
    expect(r).toEqual({ ok: false, status: 409, error: "A generation is already in progress" });
  });

  it("PINS email + slug from the stored portfolio (ignores client values)", async () => {
    setPortfolio();
    await saveBriefAndRegenerate({ portfolioId: "p1", brief, feedback: null, unlimited: true });
    const saved = mockUpdate.mock.calls[0][0].data.formData;
    expect(saved.email).toBe("owner@real.com");
    expect(saved.preferredSlug).toBe("acme");
  });

  it("under cap → queues + regenerates (status GENERATING, enqueued)", async () => {
    setPortfolio({ regenerationCount: 1, regenLimit: 5 });
    const r = await saveBriefAndRegenerate({ portfolioId: "p1", brief, feedback: "tweak", unlimited: false });
    expect(r).toMatchObject({ ok: true, queued: true, needsApproval: false });
    expect(mockUpdate.mock.calls[0][0].data.status).toBe("GENERATING");
    expect(mockJobCreate.mock.calls[0][0].data.status).toBe("QUEUED");
    expect(mockEnqueue).toHaveBeenCalled();
  });

  it("at cap + NOT unlimited → saves but NEEDS_APPROVAL (no status flip, no enqueue)", async () => {
    setPortfolio({ regenerationCount: 5, regenLimit: 5 });
    const r = await saveBriefAndRegenerate({ portfolioId: "p1", brief, feedback: null, unlimited: false });
    expect(r).toMatchObject({ ok: true, queued: false, needsApproval: true });
    expect(mockUpdate.mock.calls[0][0].data.status).toBeUndefined();
    expect(mockJobCreate.mock.calls[0][0].data.status).toBe("NEEDS_APPROVAL");
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("at cap + unlimited (admin) → bypasses the cap and queues", async () => {
    setPortfolio({ regenerationCount: 99, regenLimit: 5 });
    const r = await saveBriefAndRegenerate({ portfolioId: "p1", brief, feedback: null, unlimited: true });
    expect(r).toMatchObject({ ok: true, queued: true });
    expect(mockUpdate.mock.calls[0][0].data.status).toBe("GENERATING");
    expect(mockEnqueue).toHaveBeenCalled();
  });
});
