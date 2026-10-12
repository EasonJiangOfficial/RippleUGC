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
const attachWizardConnectedAccountsMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/campaign/finish-join-campaign", () => ({
  finishJoinOpenCampaign: (a: unknown) => finishJoinOpenCampaignMock(a),
}));
// Only the ATTACH is faked — the two normalizers stay REAL, so the bounds this
// route relies on (dedup, blank/over-long rejection, the id cap) are the
// shipping ones and not a mock's idea of them.
vi.mock("@/lib/campaign/attach-wizard-accounts", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/campaign/attach-wizard-accounts")
  >();
  return {
    ...actual,
    attachWizardConnectedAccounts: (a: unknown) =>
      attachWizardConnectedAccountsMock(a),
  };
});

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
  attachWizardConnectedAccountsMock.mockResolvedValue({
    attached: [],
    boundElsewhere: [],
  });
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

  it.each([false, true])("accepts boostedFacebookCrosspost: %s and forwards it as an edit", async value => {
    finishJoinOpenCampaignMock.mockResolvedValue({ ok: true, status: "created", campaign: { id: "replica-1", name: "Solo Run" } });
    const res = await POST(req({ boostedFacebookCrosspost: value }), params());
    expect(res.status).toBe(201);
    expect(finishJoinOpenCampaignMock).toHaveBeenCalledWith(expect.objectContaining({ edits: { boostedFacebookCrosspost: value } }));
  });

  it("refuses a non-boolean boostedFacebookCrosspost with 400 and never commits", async () => {
    const res = await POST(req({ boostedFacebookCrosspost: "false" }), params());
    expect(res.status).toBe(400);
    expect(finishJoinOpenCampaignMock).not.toHaveBeenCalled();
  });
});

/**
 * The accounts the joiner PICKED on step 5 (owner report 2026-08: the step
 * listed every account the creator owned, said "Connected", and let the server
 * guess which one to attach). `connectedAccountIds` is NOT a campaign field, so
 * finishSchema must strip it from `edits` while it still reaches the attach
 * helper — the same contract `connectedPlatforms` already had.
 */
describe("finish-commit route — connectedAccountIds (the joiner's picks)", () => {
  const OK = {
    ok: true,
    status: "created",
    campaign: { id: "replica-1", name: "Solo Run" },
  };

  it("forwards the picked ids to the attach helper and keeps them OUT of `edits`", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue(OK);

    const res = await POST(
      req({
        notes: "hi",
        connectedPlatforms: ["instagram"],
        connectedAccountIds: ["acct-1", "acct-2"],
      }),
      params(),
    );

    expect(res.status).toBe(201);
    // The commit sees ONLY campaign fields — neither hint pollutes it.
    expect(finishJoinOpenCampaignMock).toHaveBeenCalledWith({
      creatorId: SESSION_USER,
      masterCampaignId: MASTER_ID,
      edits: { notes: "hi" },
    });
    expect(attachWizardConnectedAccountsMock).toHaveBeenCalledWith({
      creatorId: SESSION_USER,
      campaignId: "replica-1",
      platforms: ["INSTAGRAM"],
      accountIds: ["acct-1", "acct-2"],
    });
  });

  it("picks ALONE (no platform hint) still run the attach — the old guard skipped it", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue(OK);
    const res = await POST(req({ connectedAccountIds: ["acct-1"] }), params());
    expect(res.status).toBe(201);
    expect(attachWizardConnectedAccountsMock).toHaveBeenCalledWith(
      expect.objectContaining({ platforms: [], accountIds: ["acct-1"] }),
    );
  });

  it("NEGATIVE — neither hint → the attach helper is never called (zero-connect finish unchanged)", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue(OK);
    const res = await POST(req({ notes: "hi" }), params());
    expect(res.status).toBe(201);
    expect(attachWizardConnectedAccountsMock).not.toHaveBeenCalled();
  });

  it("NEGATIVE — hostile ids (non-strings, blanks, over-long, duplicates, 40 of them) are bounded before they reach the DB", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue(OK);
    const hostile = [
      "acct-1",
      "acct-1",
      "",
      "   ",
      null,
      7,
      "x".repeat(200),
      ...Array.from({ length: 40 }, (_, i) => `id-${i}`),
    ];
    const res = await POST(req({ connectedAccountIds: hostile }), params());
    expect(res.status).toBe(201);
    const passed = attachWizardConnectedAccountsMock.mock.calls[0][0]
      .accountIds as string[];
    expect(passed).toHaveLength(12);
    expect(passed[0]).toBe("acct-1");
    expect(passed).not.toContain("");
    expect(passed.some((id) => id.length > 64)).toBe(false);
  });

  it("NEGATIVE — a non-array connectedAccountIds is ignored, not crashed on", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue(OK);
    const res = await POST(
      req({ connectedAccountIds: "acct-1", connectedPlatforms: ["tiktok"] }),
      params(),
    );
    expect(res.status).toBe(201);
    expect(attachWizardConnectedAccountsMock).toHaveBeenCalledWith(
      expect.objectContaining({ accountIds: [], platforms: ["TIKTOK"] }),
    );
  });

  it("an attach failure NEVER fails an already-committed join", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue(OK);
    attachWizardConnectedAccountsMock.mockRejectedValue(new Error("db down"));
    const res = await POST(req({ connectedAccountIds: ["acct-1"] }), params());
    expect(res.status).toBe(201);
    expect((await res.json()).campaignId).toBe("replica-1");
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
      message: "Only creator accounts can join a brand UGC deal.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(403);
    expect((await res.json()).upgradeRequired).toBeUndefined();
  });

  it("MASTER_NOT_FOUND → 404", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: false,
      code: "MASTER_NOT_FOUND",
      message: "This UGC deal is not open for joining.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.upgradeRequired).toBeUndefined();
    expect(body.error).toBe("This UGC deal is not open for joining.");
  });

  it("OWN_CAMPAIGN (branded master the caller owns) → 404 with the branded copy, no upgradeRequired (R2 #1)", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: false,
      code: "OWN_CAMPAIGN",
      message:
        "This UGC deal belongs to your brand — it's already yours. Manage it from your brand's UGC deals instead of joining it.",
    });
    const res = await POST(req(), params());
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.upgradeRequired).toBeUndefined();
    expect(body.error).toMatch(/your brand/i);
  });

});

/**
 * The counting / retainer / one-time flat-rate lanes (owner report 2026-08:
 * "there are two options that are locked and only set by campaign ... these are
 * open campaigns. There are no brands controlling them"). finishSchema now
 * DECLARES all six so a NOT-sponsored joiner's numbers survive zod instead of
 * being dropped by the unknown-key strip. Bounds mirror patchSchema in PATCH
 * /api/campaigns/[id] byte-for-byte; the brand strip that protects a SPONSORED
 * master lives in finishJoinOpenCampaign (mocked here, pinned in
 * lib/campaign/__tests__/finish-join-campaign.test.ts).
 */
describe("finish-commit route — counting / retainer / flat-rate lanes", () => {
  it("forwards all six as `edits` instead of dropping them", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: true,
      status: "created",
      campaign: { id: "replica-1", name: "Solo Run" },
    });

    const res = await POST(
      req({
        viewAggregationMode: "COMBINED",
        viewFreezeDays: 21,
        retainerEnabled: true,
        retainerAmount: 99,
        flatRateEnabled: true,
        flatRateAmount: 777,
      }),
      params(),
    );

    expect(res.status).toBe(201);
    expect(finishJoinOpenCampaignMock).toHaveBeenCalledWith(
      expect.objectContaining({
        edits: {
          viewAggregationMode: "COMBINED",
          viewFreezeDays: 21,
          retainerEnabled: true,
          retainerAmount: 99,
          flatRateEnabled: true,
          flatRateAmount: 777,
        },
      }),
    );
  });

  it("accepts the CLEARED forms (viewFreezeDays null = inherit, lane off = false/null)", async () => {
    finishJoinOpenCampaignMock.mockResolvedValue({
      ok: true,
      status: "created",
      campaign: { id: "replica-1", name: "Solo Run" },
    });
    const res = await POST(
      req({
        viewFreezeDays: null,
        retainerEnabled: false,
        retainerAmount: null,
        flatRateEnabled: false,
        flatRateAmount: null,
      }),
      params(),
    );
    expect(res.status).toBe(201);
    expect(finishJoinOpenCampaignMock).toHaveBeenCalledWith(
      expect.objectContaining({
        edits: expect.objectContaining({
          viewFreezeDays: null,
          retainerEnabled: false,
          flatRateAmount: null,
        }),
      }),
    );
  });

  it.each([
    ["viewAggregationMode", { viewAggregationMode: "SUM" }],
    ["viewFreezeDays over 365", { viewFreezeDays: 400 }],
    ["viewFreezeDays under 1", { viewFreezeDays: 0 }],
    ["negative retainerAmount", { retainerAmount: -1 }],
    ["negative flatRateAmount", { flatRateAmount: -1 }],
    ["retainerAmount over MAX_PAY_RATE", { retainerAmount: 1e12 }],
    ["flatRateAmount over MAX_PAY_RATE", { flatRateAmount: 1e12 }],
  ])("NEGATIVE — %s → 400, commit never runs", async (_label, body) => {
    const res = await POST(req(body), params());
    expect(res.status).toBe(400);
    expect(finishJoinOpenCampaignMock).not.toHaveBeenCalled();
  });

  // JSON has no Infinity literal, but `1e400` PARSES to Infinity — the only way
  // a non-finite money amount can actually reach this route, so it is asserted
  // on a RAW body rather than through JSON.stringify (which would silently
  // rewrite Number.POSITIVE_INFINITY to null and test nothing).
  it("NEGATIVE — a raw 1e400 flat rate (parses to Infinity) → 400, commit never runs", async () => {
    const res = await POST(rawReq('{"flatRateAmount":1e400}'), params());
    expect(res.status).toBe(400);
    expect(finishJoinOpenCampaignMock).not.toHaveBeenCalled();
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
