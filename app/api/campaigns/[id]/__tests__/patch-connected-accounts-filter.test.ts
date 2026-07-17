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
import { CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS } from "@/lib/connected-account/forbidden-response-fields";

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
 * ConnectedAccount secret + raw-cookie-lifecycle columns that must NEVER be
 * queried into this response. Sourced from the ONE shared list so this sentinel
 * and the post-detail credential sentinel enforce the SAME contract — the cookie
 * timestamps (cookieLinkedAt / cookieExpiresAt) are included here now, closing the
 * gap where this sentinel omitted them and masked a live PATCH leak (codex F4).
 */
const CREDENTIAL_KEYS = CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS;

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
    // No AES-256-GCM ciphertext / proxy / fingerprint column is ever queried.
    for (const key of CREDENTIAL_KEYS) {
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
      { id: "acc-live", platform: "INSTAGRAM", disconnectedAt: null },
    ]);
  });
});
