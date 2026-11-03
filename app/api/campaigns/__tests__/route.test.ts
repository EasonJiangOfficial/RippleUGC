/**
 * Tests for POST /api/campaigns — campaign creation, focused on the name-conflict
 * check after the soft-archive change (Bugbot finding 2).
 *
 * The name-conflict check must consider ONLY active campaigns (archivedAt: null):
 *   - reusing a name that belongs only to an ARCHIVED campaign succeeds (a
 *     creator with headroom can recreate it);
 *   - colliding with an ACTIVE campaign of the same name still 409s.
 *
 * Mocks the session, plan check, and prisma so we test the route wiring without
 * a DB. (The DB also enforces this via a PARTIAL unique on (userId, name) WHERE
 * archivedAt IS NULL — see migration 20260608110000_campaign_active_name_unique.)
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const canCreateCampaignMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const campaignCreateMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => ({ actingUserId: "user-1", error: null }),
}));

vi.mock("@/lib/plan", () => ({
  canCreateCampaign: (...a: unknown[]) => canCreateCampaignMock(...a),
  incrementCampaignUsage: vi.fn(),
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    campaign: {
      findFirst: (a: unknown) => campaignFindFirstMock(a),
      create: (a: unknown) => campaignCreateMock(a),
    },
    // The cap check, name check and create run in ONE transaction under the
    // creator's deal-cap advisory lock (lib/campaigns/deal-write.ts).
    $executeRaw: vi.fn(),
    $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
  };
  return { prisma };
});

import { POST } from "../route";

const USER_ID = "user-1";

function postReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/campaigns", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  canCreateCampaignMock.mockResolvedValue({ allowed: true });
});

describe("POST /api/campaigns — name conflict scoped to active campaigns", () => {
  it("creates a campaign reusing a name that belongs only to an ARCHIVED campaign", async () => {
    // No ACTIVE campaign with this name → findFirst returns null → create proceeds.
    campaignFindFirstMock.mockResolvedValue(null);
    campaignCreateMock.mockResolvedValue({
      id: "new-1",
      name: "Summer Push",
      paymentPerVideo: null,
      connectedAccounts: [],
    });

    const res = await POST(postReq({ name: "Summer Push" }));
    expect(res.status).toBe(201);

    // The conflict check must be scoped to active rows (archivedAt: null).
    expect(campaignFindFirstMock).toHaveBeenCalledWith({
      where: { userId: USER_ID, name: "Summer Push", archivedAt: null },
      select: { id: true },
    });
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
  });

  it("409s when an ACTIVE campaign with the same name already exists", async () => {
    campaignFindFirstMock.mockResolvedValue({ id: "existing-1" });

    const res = await POST(postReq({ name: "Summer Push" }));
    const json = await res.json();
    expect(res.status).toBe(409);
    expect(json.error).toMatch(/already exists/i);
    expect(campaignCreateMock).not.toHaveBeenCalled();
  });

  it("403s (does not check name) when the plan cap is reached", async () => {
    canCreateCampaignMock.mockResolvedValue({
      allowed: false,
      reason: "Upgrade to create more campaigns",
    });

    const res = await POST(postReq({ name: "Summer Push" }));
    const json = await res.json();
    expect(res.status).toBe(403);
    expect(json.upgradeRequired).toBe(true);
    expect(campaignFindFirstMock).not.toHaveBeenCalled();
    expect(campaignCreateMock).not.toHaveBeenCalled();
  });

  it("400s on an empty name (schema rejects min length)", async () => {
    const res = await POST(postReq({ name: "" }));
    expect(res.status).toBe(400);
    expect(campaignCreateMock).not.toHaveBeenCalled();
  });
});
