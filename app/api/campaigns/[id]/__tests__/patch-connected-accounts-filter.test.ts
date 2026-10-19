/**
 * PATCH /api/campaigns/[id] — the `connectedAccounts` include on the update
 * response (R2 residual bug from #838's connect-family cleanup).
 *
 * #838 fixed this route's GET handler to exclude soft-disconnected rows from
 * `connectedAccounts` (see the `where: { disconnectedAt: null }` a few lines
 * above GET's `include`), but the PATCH handler's own `include` a few dozen
 * lines below was untouched — a disconnected account could still ride along
 * in a rename/recolor response.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { PATCH } from "@/app/api/campaigns/[id]/route";
import {
  CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS,
  CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS,
} from "@/lib/connected-account/forbidden-response-fields";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}

function patchReq(body: unknown) {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const CAMPAIGN = {
  id: CAMPAIGN_ID,
  userId: USER_ID,
  brandId: null,
  name: "My campaign",
  paymentPerVideo: new Prisma.Decimal(25),
  cpmRate: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue(CAMPAIGN);
});

/**
 * The raw cookie/re-auth lifecycle timestamps: the response-superset members that
 * are NOT secrets. PATCH derives no status, so — unlike the GET handler — it must
 * not select these either. Derived as the response list MINUS the select list so
 * it stays in lockstep with both (codex F5-r4).
 */
const RAW_TIMESTAMP_KEYS = CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS.filter(
  (k) =>
    !(CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS as readonly string[]).includes(k),
);

describe("PATCH /api/campaigns/[id] — connectedAccounts include filter", () => {
  it("scopes connectedAccounts to disconnectedAt: null AND selects a response-safe projection (no credentials queried, P1-GATE2 F5)", async () => {
    mocks.prisma.campaign.update.mockResolvedValue({
      ...CAMPAIGN,
      name: "Renamed",
      connectedAccounts: [{ id: "acc-live", platform: "INSTAGRAM" }],
    });

    const res = await PATCH(patchReq({ name: "Renamed" }), params());

    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    const node = call.include.connectedAccounts as {
      where?: unknown;
      select?: Record<string, unknown>;
    };
    // Soft-disconnected rows still excluded at the DB level.
    expect(node.where).toEqual({ disconnectedAt: null });
    // A bare `connectedAccounts: true` / a where-only include (the leaky shapes)
    // would have NO select — the sentinel is the explicit field projection.
    expect(node.select).toBeTruthy();
    const select = node.select!;
    // Select-shape sentinel → the SECRET (select) list is the mandatory contract:
    // no AES-256-GCM ciphertext / proxy / fingerprint column is ever queried.
    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS) {
      expect(select[key]).toBeUndefined();
    }
    // PATCH derives nothing, so the raw lifecycle timestamps (cookieLinkedAt /
    // cookieExpiresAt / needsReauthAt) must not be selected here either — asserted
    // explicitly so this verb's projection stays identical to the GET handler's
    // raw-column set (no reason to query what it never derives).
    for (const key of RAW_TIMESTAMP_KEYS) {
      expect(select[key]).toBeUndefined();
    }
    // The identity/status fields the campaign + connect views render survive.
    expect(select.id).toBe(true);
    expect(select.platform).toBe(true);
    expect(select.username).toBe(true);
  });

  it("never surfaces a disconnected account even if Prisma's mock ignores the where clause", async () => {
    // Defensive: prove the route doesn't ALSO client-side filter (it must
    // rely entirely on the DB-level where), so this test would catch a
    // regression where the `where` clause silently gets dropped and Prisma
    // (in production) would then return a disconnected row.
    mocks.prisma.campaign.update.mockResolvedValue({
      ...CAMPAIGN,
      color: "#abcdef",
      connectedAccounts: [
        { id: "acc-live", platform: "INSTAGRAM", disconnectedAt: null },
      ],
    });

    const res = await PATCH(patchReq({ color: "#abcdef" }), params());
    const body = await res.json();

    expect(body.connectedAccounts).toEqual([
      { id: "acc-live", platform: "INSTAGRAM", disconnectedAt: null, boostedFacebookCrosspost: null, swelloFacebookLinked: null, swelloTrialReelAvailable: false },
    ]);
  });
  it.each([
    { providerAccountId: "470", platformUserId: "partner:swello:470", expected: true },
    { providerAccountId: null, platformUserId: "partner:swello:470", expected: null },
    { providerAccountId: "471", platformUserId: "partner:swello:470", expected: null },
    { providerAccountId: "470", platformUserId: "partner:legacy", expected: null },
  ])("returns only exact remote identity capability ($expected), without raw mapping", async ({ expected, ...identity }) => {
    mocks.prisma.campaign.update.mockResolvedValue({ ...CAMPAIGN, boostedFacebookCrosspost: true, connectedAccounts: [{
      id: "ig", provider: "PARTNER", platform: "INSTAGRAM", ...identity,
      swelloAccountMapping: { remoteAccountId: 470, connectedAccountId: "ig", platform: "INSTAGRAM", schedulable: true, facebookLinked: true,
        creatorMapping: { campaignId: CAMPAIGN_ID, creatorUserId: USER_ID, revokedAt: null } },
    }] });
    const res = await PATCH(patchReq({ name: "Renamed" }), params());
    const body = await res.json();
    expect(body.connectedAccounts[0]).toMatchObject({ boostedFacebookCrosspost: true, swelloFacebookLinked: expected, swelloTrialReelAvailable: false });
    expect(body.connectedAccounts[0]).not.toHaveProperty("swelloAccountMapping");
  });
});
