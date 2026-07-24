/**
 * POST /api/campaigns/joinable/[id]/join — FINISH-commit route (Resolution B).
 *
 * The join wizard commits here at FINISH (not at entry). This suite pins:
 *   - T9 (actor): the joiner is the raw SESSION user — the route resolves via
 *     requireSession and passes THAT id as creatorId (the join flow is
 *     deliberately NOT impersonation-aware; the route never imports
 *     resolveActingUserId).
 *   - the edited config in the POST body is forwarded to finishJoinOpenCampaign
 *     as `edits`.
 *   - status mapping the wizard's finish phase machine depends on:
 *       created       → 201 { campaignId }
 *       already-joined → 200 { campaignId }   (idempotent re-join)
 *       PLAN_CAP      → 403 { upgradeRequired }
 *       NOT_CREATOR   → 403 (no upgradeRequired)
 *       MASTER_NOT_FOUND → 404
 *       OWN_CAMPAIGN  → 404 (self-join is allowed for STANDALONE masters, but a
 *                       BRANDED master the caller owns is rejected — R2 #1)
 *   - a malformed pay edit → 400 (never reaches the commit).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireSessionMock = vi.fn();
const finishJoinOpenCampaignMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/campaign/finish-join-campaign", () => ({
  finishJoinOpenCampaign: (a: unknown) => finishJoinOpenCampaignMock(a),
}));

import { POST } from "../route";

const SESSION_USER = "creator-1";
const MASTER_ID = "master-a";

function params() {
  return { params: Promise.resolve({ id: MASTER_ID }) };
}
function req(body?: unknown) {
  return new NextRequest(
    `http://localhost/api/campaigns/joinable/${MASTER_ID}/join`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
}
/** A request carrying a RAW (possibly malformed) body string, verbatim. */
function rawReq(bodyString: string) {
  return new NextRequest(
    `http://localhost/api/campaigns/joinable/${MASTER_ID}/join`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bodyString,
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: SESSION_USER, error: null });
});

describe("finish-commit route — actor + edit forwarding (T9)", () => {
  it("passes the SESSION user as creatorId and forwards the edited config as `edits`", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: true,
      status: "created",
      campaign: { id: "replica-1", name: "Solo Run" },
    });

    const res = await POST(
      req({ name: "Solo Run", dailyVideos: 3, paymentPerVideo: 20, notes: "hi" }),
      params(),
    );

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.campaignId).toBe("replica-1");
    expect(finishJoinOpenCampaignMock).toHaveBeenCalledWith({
      creatorId: SESSION_USER,
      masterCampaignId: MASTER_ID,
      edits: { name: "Solo Run", dailyVideos: 3, paymentPerVideo: 20, notes: "hi" },
    });
  });

  it("an empty / missing body is valid → edits defaults to {} (accept the master defaults)", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: true,
      status: "created",
      campaign: { id: "replica-1", name: "Acme Open" },
    });

    const res = await POST(req(), params());

    expect(res.status).toBe(201);
    expect(finishJoinOpenCampaignMock).toHaveBeenCalledWith(
      expect.objectContaining({ creatorId: SESSION_USER, edits: {} }),
    );
  });
});

describe("finish-commit route — status mapping", () => {
  it("already-joined → 200 { campaignId } (idempotent re-join)", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: true,
      status: "already-joined",
      campaign: { id: "replica-existing", name: "Acme Open" },
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(200);
    expect((await res.json()).campaignId).toBe("replica-existing");
  });

  it("linked → 200 { campaignId } (an eligible same-name row re-pointed into this master)", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: true,
      status: "linked",
      campaign: { id: "replica-linked", name: "Acme Open" },
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(200);
    expect((await res.json()).campaignId).toBe("replica-linked");
  });

  it("NAME_CONFLICT → 409 with the legacy error body, no upgradeRequired", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: false,
      code: "NAME_CONFLICT",
      message:
        "You already have a campaign with this name in another campaign group. Rename it first, then join.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe(
      "You already have a campaign with this name in another campaign group. Rename it first, then join.",
    );
    expect(body.upgradeRequired).toBeUndefined();
  });

  it("PLAN_CAP → 403 with upgradeRequired", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: false,
      code: "PLAN_CAP",
      message: "Campaign limit reached.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(403);
    expect((await res.json()).upgradeRequired).toBe(true);
  });

  it("NOT_CREATOR → 403 WITHOUT upgradeRequired", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: false,
      code: "NOT_CREATOR",
      message: "Only creator accounts can join a brand campaign.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(403);
    expect((await res.json()).upgradeRequired).toBeUndefined();
  });

  it("MASTER_NOT_FOUND → 404", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: false,
      code: "MASTER_NOT_FOUND",
      message: "This campaign is not open for joining.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.upgradeRequired).toBeUndefined();
    expect(body.error).toBe("This campaign is not open for joining.");
  });

  it("OWN_CAMPAIGN (branded master the caller owns) → 404 with the branded copy, no upgradeRequired (R2 #1)", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: false,
      code: "OWN_CAMPAIGN",
      message:
        "This campaign belongs to your brand — it's already yours. Manage it from your brand's campaigns instead of joining it.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.upgradeRequired).toBeUndefined();
    expect(body.error).toMatch(/your brand/i);
  });

});

describe("finish-commit route — input validation", () => {
  it("a malformed pay edit (negative paymentPerVideo) → 400, commit never runs", async () => {
    const res = await POST(req({ paymentPerVideo: -5 }), params());
    expect(res.status).toBe(400);
    expect(finishJoinOpenCampaignMock).not.toHaveBeenCalled();
  });

  it("more than 5 hashtags → 400, commit never runs", async () => {
    const res = await POST(
      req({ defaultHashtags: "#a #b #c #d #e #f" }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(finishJoinOpenCampaignMock).not.toHaveBeenCalled();
  });

  it("PAY_INVALID (bad resulting pay structure) → 400, no upgradeRequired", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: false,
      code: "PAY_INVALID",
      message:
        "Choose either view bonuses or CPM pay, not both. One bonus type per campaign for now.",
    });
    const res = await POST(
      req({ viewBonuses: [{ views: 1000, bonus: 2 }] }),
      params(),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/view bonuses or CPM/i);
    expect(body.upgradeRequired).toBeUndefined();
  });

  // R2 #5: a NON-empty but MALFORMED body must 400 with ZERO side effects — the
  // old `req.json().catch(() => ({}))` swallowed it and committed with the master
  // defaults, an irreversible join the joiner never confirmed.
  it("a malformed / truncated JSON body → 400, commit never runs", async () => {
    const res = await POST(rawReq('{"name":"Solo Run",'), params());
    expect(res.status).toBe(400);
    expect(finishJoinOpenCampaignMock).not.toHaveBeenCalled();
  });

  it("an explicit empty-string body is still treated as 'no edits' → edits {}", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: true,
      status: "created",
      campaign: { id: "replica-1", name: "Acme Open" },
    });
    const res = await POST(rawReq(""), params());
    expect(res.status).toBe(201);
    expect(finishJoinOpenCampaignMock).toHaveBeenCalledWith(
      expect.objectContaining({ edits: {} }),
    );
  });
});

// Server-side dailyVideos cap (DoS hardening): the wizard clamps client-side
// (MAX_DAILY_VIDEOS, components/onboarding/wizard-core.ts — unified at 30 as
// of the 2026-07-24 small-UI batch, was 10) and the campaign detail page
// clamps to 30, but this route's finishSchema previously accepted ANY
// int >= 1 — a hostile dailyVideos:1e9 reaches lib/drive/custom-times.ts's
// `for (let i = 0; i < dailyVideos; i++)`, which allocates a ~1e9-element
// array (OOM). 30 mirrors the (now unified) UI clamp.
describe("finish-commit route — dailyVideos server-side cap", () => {
  it("dailyVideos: 1_000_000_000 → 400, commit never runs", async () => {
    const res = await POST(req({ dailyVideos: 1_000_000_000 }), params());
    expect(res.status).toBe(400);
    expect(finishJoinOpenCampaignMock).not.toHaveBeenCalled();
  });

  it("dailyVideos: 30 (the cap) → accepted and forwarded", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: true,
      status: "created",
      campaign: { id: "replica-1", name: "Solo Run" },
    });
    const res = await POST(req({ dailyVideos: 30 }), params());
    expect(res.status).toBe(201);
    expect(finishJoinOpenCampaignMock).toHaveBeenCalledWith(
      expect.objectContaining({ edits: expect.objectContaining({ dailyVideos: 30 }) }),
    );
  });

  it("dailyVideos: 10 (regression — an arbitrary valid value below the cap) → accepted", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: true,
      status: "created",
      campaign: { id: "replica-1", name: "Solo Run" },
    });
    const res = await POST(req({ dailyVideos: 10 }), params());
    expect(res.status).toBe(201);
    expect(finishJoinOpenCampaignMock).toHaveBeenCalledWith(
      expect.objectContaining({ edits: expect.objectContaining({ dailyVideos: 10 }) }),
    );
  });
});
