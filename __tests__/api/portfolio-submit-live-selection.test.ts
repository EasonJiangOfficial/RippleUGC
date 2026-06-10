/**
 * Tests for the live-example SELECTION persistence on
 * POST /api/portfolio/submit.
 *
 * The selection (account ids + live flag + owning user + the unguessable
 * publicId) persists on dedicated Portfolio columns — never a frozen copy of
 * the videos, and never inside formData (one source of truth; manual briefs
 * stay byte-compatible).
 *
 * Coverage:
 *   - manual submit (no selection)        → no live columns, no publicId,
 *                                            formData untouched
 *   - selection while signed out          → 401, nothing persisted
 *   - selection with foreign/stale ids    → 400, nothing persisted
 *   - happy path                          → columns set, 32-hex publicId,
 *                                            liveExamples STRIPPED from the
 *                                            stored formData
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const portfolioCreateMock = vi.fn();
const jobCreateMock = vi.fn();
const jobUpdateMock = vi.fn();
const accountFindManyMock = vi.fn();
const getServerSessionMock = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => getServerSessionMock(...args),
}));

vi.mock("@/lib/auth", () => ({ authOptions: {} }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        portfolio: { create: (args: unknown) => portfolioCreateMock(args) },
        portfolioJob: { create: (args: unknown) => jobCreateMock(args) },
      }),
    portfolioJob: { update: (args: unknown) => jobUpdateMock(args) },
    connectedAccount: {
      findMany: (args: unknown) => accountFindManyMock(args),
    },
  },
}));

vi.mock("@/lib/rate-limit", () => ({ getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/portfolio/rate-limit", () => ({
  limitSubmitByIp: vi.fn(async () => ({ allowed: true })),
  limitSubmitByEmail: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/portfolio/slug", () => ({
  allocateSlug: vi.fn(async (s: string) => s),
}));
vi.mock("@/lib/portfolio/magic-link", () => ({
  createMagicLink: vi.fn(async () => ({ rawToken: "tok" })),
  buildStatusUrl: vi.fn(() => "https://rippleugc.com/status?token=tok"),
}));
vi.mock("@/lib/portfolio/email", () => ({
  sendMagicLinkEmail: vi.fn(async () => undefined),
}));
vi.mock("@/lib/portfolio/queue", () => ({
  enqueuePortfolioJob: vi.fn(async () => "bull-1"),
}));
vi.mock("@/lib/portfolio/vercel", () => ({
  subdomainFor: (slug: string) => `${slug}.rippleugc.com`,
}));
vi.mock("@/lib/portfolio/brand-ingest", () => ({
  ingestSubmittedBrands: vi.fn(async () => undefined),
}));
vi.mock("@/lib/portfolio/settings", () => ({
  getPortfolioSettings: vi.fn(async () => ({
    generationEnabled: true,
    defaultRegenLimit: 5,
  })),
}));

import { POST } from "@/app/api/portfolio/submit/route";

const BASE_FORM = {
  email: "ava@example.com",
  displayName: "Ava",
  preferredSlug: "ava",
  niches: ["beauty"],
  handles: [{ platform: "TIKTOK", handle: "@ava" }],
};

function makeReq(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/portfolio/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getServerSessionMock.mockResolvedValue(null);
  accountFindManyMock.mockResolvedValue([]);
  portfolioCreateMock.mockImplementation((args: { data: unknown }) =>
    Promise.resolve({ id: "pf1", ...(args.data as object) }),
  );
  jobCreateMock.mockResolvedValue({ id: "job1" });
  jobUpdateMock.mockResolvedValue({});
});

describe("POST /api/portfolio/submit — live selection persistence", () => {
  it("manual submit persists NO live columns and no publicId", async () => {
    const res = await POST(makeReq(BASE_FORM));
    expect(res.status).toBe(200);
    const data = portfolioCreateMock.mock.calls[0][0].data;
    expect(data.liveExamplesEnabled).toBeUndefined();
    expect(data.liveExampleAccountIds).toBeUndefined();
    expect(data.liveExampleUserId).toBeUndefined();
    expect(data.publicId).toBeUndefined();
    expect(getServerSessionMock).not.toHaveBeenCalled();
  });

  it("rejects a selection from a signed-out visitor with 401", async () => {
    const res = await POST(
      makeReq({ ...BASE_FORM, liveExamples: { accountIds: ["acc1"] } }),
    );
    expect(res.status).toBe(401);
    expect(portfolioCreateMock).not.toHaveBeenCalled();
  });

  it("rejects account ids the session user does not own with 400", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "user1" } });
    // Only one of the two requested ids resolves under this user.
    accountFindManyMock.mockResolvedValue([{ id: "acc1" }]);
    const res = await POST(
      makeReq({ ...BASE_FORM, liveExamples: { accountIds: ["acc1", "theft"] } }),
    );
    expect(res.status).toBe(400);
    expect(portfolioCreateMock).not.toHaveBeenCalled();
    // Ownership re-validation is platform- and owner-scoped.
    expect(accountFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "user1",
          disconnectedAt: null,
          platform: { in: ["INSTAGRAM", "TIKTOK"] },
        }),
      }),
    );
  });

  it("persists the SELECTION (ids + flag + owner + 32-hex publicId), not videos", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "user1" } });
    accountFindManyMock.mockResolvedValue([{ id: "acc1" }, { id: "acc2" }]);
    const res = await POST(
      makeReq({ ...BASE_FORM, liveExamples: { accountIds: ["acc1", "acc2"] } }),
    );
    expect(res.status).toBe(200);
    const data = portfolioCreateMock.mock.calls[0][0].data;
    expect(data.liveExamplesEnabled).toBe(true);
    expect(data.liveExampleAccountIds).toEqual(["acc1", "acc2"]);
    expect(data.liveExampleUserId).toBe("user1");
    expect(data.publicId).toMatch(/^[0-9a-f]{32}$/);
    // The persisted data is a SELECTION — no video/post fields anywhere.
    expect(JSON.stringify(data)).not.toMatch(/thumbnailUrl|viewCount|postId/);
  });

  it("STRIPS liveExamples from the stored formData (columns are the one source of truth)", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "user1" } });
    accountFindManyMock.mockResolvedValue([{ id: "acc1" }]);
    await POST(
      makeReq({ ...BASE_FORM, liveExamples: { accountIds: ["acc1"] } }),
    );
    const data = portfolioCreateMock.mock.calls[0][0].data;
    expect("liveExamples" in (data.formData as object)).toBe(false);
  });
});
