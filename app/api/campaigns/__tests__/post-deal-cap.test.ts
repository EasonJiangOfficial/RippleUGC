/**
 * POST /api/campaigns delegates to createCreatorDeal (lib/campaigns/deal-write.ts):
 * the cap refusal keeps the creator's own sentence and 403 body, the lock is
 * taken before the cap check, and the body stays its four fields (a posting
 * target sent here is ignored, as before).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  requireSession: vi.fn(),
  canCreateCampaign: vi.fn(),
  executeRaw: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: () => m.requireSession() }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/plan", () => ({
  canCreateCampaign: (...a: unknown[]) => m.canCreateCampaign(...a),
  incrementCampaignUsage: vi.fn(),
}));
vi.mock("@/lib/prisma", () => {
  const prisma = {
    campaign: { findFirst: m.findFirst, create: m.create },
    $executeRaw: m.executeRaw,
    $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
  };
  return { prisma };
});

import { POST } from "../route";

const post = (body: unknown) =>
  POST(
    new NextRequest("http://localhost/api/campaigns", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.requireSession.mockResolvedValue({ userId: "user-1", error: null });
  m.findFirst.mockResolvedValue(null);
  m.create.mockImplementation((args: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: "new-1", paymentPerVideo: null, connectedAccounts: [], ...args.data }),
  );
});

describe("POST /api/campaigns — deal cap through createCreatorDeal", () => {
  it("a cap refusal is the creator's own sentence in today's 403 body", async () => {
    const reason = "Ripple Lite includes 1 UGC Deal, and you have 1. Archive one you have finished, or upgrade for more. Archiving keeps all of its posts and data.";
    m.canCreateCampaign.mockResolvedValue({
      allowed: false,
      reason,
      cap: { allowed: false, plan: "LITE", limit: 1, count: 1, trialEnded: false },
    });
    const res = await post({ name: "Spring" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: reason, upgradeRequired: true });
    expect(m.findFirst).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });

  it("takes the lock before the cap check, and ignores a posting target", async () => {
    m.canCreateCampaign.mockResolvedValue({ allowed: true });
    const res = await post({ name: "Spring", dailyVideos: 50 });
    expect(res.status).toBe(201);
    expect(m.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      m.canCreateCampaign.mock.invocationCallOrder[0],
    );
    expect(m.canCreateCampaign.mock.calls[0][0]).toBe("user-1");
    expect(m.create.mock.calls[0][0].data).toEqual({ userId: "user-1", name: "Spring" });
  });
});
