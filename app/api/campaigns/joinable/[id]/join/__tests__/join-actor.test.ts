/**
 * POST /api/campaigns/joinable/[id]/join — actor invariant + status mapping.
 *
 * The JOIN wizard performs its join through this route. Two things are pinned:
 *   - T9 (actor): the joiner is the raw SESSION user — the route resolves via
 *     requireSession and passes THAT id as creatorId, never resolveActingUserId
 *     (the join flow is deliberately NOT impersonation-aware).
 *   - status mapping the wizard's entry phase machine depends on:
 *       created → 201 { campaignId }        (T ready)
 *       PLAN_CAP → 403 { upgradeRequired }   (T6 capped)
 *       NAME_CONFLICT → 409                  (T7 inline error)
 *       NOT_CREATOR → 403 (no upgradeRequired) (T10 creator-required)
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const resolveActingUserIdMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const joinBrandCampaignMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { campaign: { findFirst: (a: unknown) => campaignFindFirstMock(a) } },
}));
vi.mock("@/lib/campaign/join-campaign", () => ({
  joinBrandCampaign: (a: unknown) => joinBrandCampaignMock(a),
}));

import { POST } from "../route";

const SESSION_USER = "creator-1";
const MASTER_ID = "master-a";

function params() {
  return { params: Promise.resolve({ id: MASTER_ID }) };
}
function req() {
  return new NextRequest(
    `http://localhost/api/campaigns/joinable/${MASTER_ID}/join`,
    { method: "POST" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: SESSION_USER, error: null });
  // A valid, open, standalone master passes the route's own gate.
  campaignFindFirstMock.mockResolvedValue({
    id: MASTER_ID,
    name: "Acme Open",
    userId: "admin-9",
    brandId: "brand-7",
    isMaster: true,
    brand: { brandName: "Acme", name: null },
  });
});

describe("join route — actor invariant (T9)", () => {
  it("passes the SESSION user as creatorId and never calls resolveActingUserId", async () => {
    joinBrandCampaignMock.mockResolvedValue({
      ok: true,
      status: "created",
      campaign: { id: "replica-1" },
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.campaignId).toBe("replica-1");
    // creatorId is the raw session user — not an impersonated acting id.
    expect(joinBrandCampaignMock).toHaveBeenCalledWith(
      expect.objectContaining({ creatorId: SESSION_USER, masterCampaignId: MASTER_ID }),
    );
    expect(requireSessionMock).toHaveBeenCalledTimes(1);
    expect(resolveActingUserIdMock).not.toHaveBeenCalled();
  });
});

describe("join route — status mapping the wizard depends on", () => {
  it("PLAN_CAP → 403 with upgradeRequired (T6 capped screen)", async () => {
    joinBrandCampaignMock.mockResolvedValue({
      ok: false,
      code: "PLAN_CAP",
      message: "Campaign limit reached.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.upgradeRequired).toBe(true);
  });

  it("NAME_CONFLICT → 409 (T7 inline error)", async () => {
    joinBrandCampaignMock.mockResolvedValue({
      ok: false,
      code: "NAME_CONFLICT",
      message: "You already have a campaign with this name.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.upgradeRequired).toBeUndefined();
  });

  it("NOT_CREATOR → 403 WITHOUT upgradeRequired (T10 creator-required)", async () => {
    joinBrandCampaignMock.mockResolvedValue({
      ok: false,
      code: "NOT_CREATOR",
      message: "Only creator accounts can join a brand campaign.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.upgradeRequired).toBeUndefined();
  });
});
