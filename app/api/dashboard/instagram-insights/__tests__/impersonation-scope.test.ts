/**
 * GET /api/dashboard/instagram-insights — impersonation cross-tenant scope
 * (VIEW-AS wave B / B3).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. The widget picks M's FIRST direct-Meta IG account; if that
 * account's campaign is owned by org B its insights + handle + profile pic would
 * leak. Under impersonation the candidate set is restricted to accounts whose
 * campaign is owned by the bound org; a campaignless account is denied
 * (fail-closed). Real scopeControlledCampaignIds runs against mocked Prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  fetchAccountInsights: vi.fn(),
  decrypt: vi.fn(),
  prisma: {
    connectedAccount: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    campaign: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (v: string) => mocks.decrypt(v) }));
vi.mock("@/lib/instagram/insights", () => ({
  fetchAccountInsights: (...args: unknown[]) => mocks.fetchAccountInsights(...args),
}));

import { GET } from "@/app/api/dashboard/instagram-insights/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

const TENANT: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

/** accB (org B) is FIRST by createdAt — so a naive findFirst would leak it. */
const DIRECT_ACCOUNTS = [
  { username: "handle-B", profilePictureUrl: "b.jpg", platformUserId: "ig-B", accessToken: "ENC-B", campaignId: "campB" },
  { username: "handle-A", profilePictureUrl: "a.jpg", platformUserId: "ig-A", accessToken: "ENC-A", campaignId: "campA" },
  { username: "handle-null", profilePictureUrl: "n.jpg", platformUserId: "ig-N", accessToken: "ENC-N", campaignId: null },
];

/**
 * Which of the route's two connectedAccount queries this call is.
 *
 * The route no longer names a single provider. It filters on the shared
 * aggregator table (lib/providers/placeholder-token.ts): `{ in: [...] }` for
 * the "do they have any aggregator IG account" count, `{ notIn: [...] }` for
 * the direct-IG candidates. Discriminating on `{ in: ... }` keeps this mock
 * honest for a third aggregator, where `=== "POST_FOR_ME"` silently routed the
 * OUTSTAND-inclusive query down the direct-account branch.
 *
 * The assertions below are unchanged — this only tells the two calls apart.
 */
function isPfmWhere(args: {
  where?: { provider?: { in?: readonly string[] } | unknown };
}): boolean {
  const provider = args?.where?.provider;
  return (
    typeof provider === "object" &&
    provider !== null &&
    Array.isArray((provider as { in?: unknown }).in)
  );
}

function viewingAs(scopeOrgId: string) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.decrypt.mockReturnValue("plaintext-token");
  mocks.fetchAccountInsights.mockResolvedValue({ reach: 1000, impressions: 2000 });
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve((args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean)),
  );
  // Direct-IG candidates (impersonation path). PFM candidates default empty.
  mocks.prisma.connectedAccount.findMany.mockImplementation((args: { where?: { provider?: unknown } }) =>
    Promise.resolve(isPfmWhere(args) ? [] : DIRECT_ACCOUNTS),
  );
  // Self path uses findFirst → returns the FIRST account (accB / org B).
  mocks.prisma.connectedAccount.findFirst.mockResolvedValue(DIRECT_ACCOUNTS[0]);
  mocks.prisma.connectedAccount.count.mockResolvedValue(0);
});

describe("GET /api/dashboard/instagram-insights — impersonation tenant scope", () => {
  it("picks the bound-org account, skipping the foreign one that sorts first", async () => {
    viewingAs(ORG_A);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    // The org-A account is served, NOT the org-B account that sorts first.
    expect(body.account.username).toBe("handle-A");
    expect(JSON.stringify(body)).not.toContain("handle-B");
    // The insights fetch ran against the org-A account's token.
    expect(mocks.decrypt).toHaveBeenCalledWith("ENC-A");
    expect(mocks.fetchAccountInsights).toHaveBeenCalledWith("ig-A", "plaintext-token", expect.any(Number), expect.any(Number));
  });

  it("returns account:null (no insights) when NONE of M's IG accounts belong to the bound org", async () => {
    viewingAs("brand-UNRELATED");

    const res = await GET();
    const body = await res.json();
    expect(body.account).toBeNull();
    expect(body.accountInsights).toBeNull();
    expect(mocks.fetchAccountInsights).not.toHaveBeenCalled();
  });

  it("does NOT flag PFM_ONLY when M's only PFM IG account is in a foreign org (scoped fail-closed)", async () => {
    viewingAs(ORG_A);
    // No direct-IG accounts at all; one PFM account tied to org B.
    mocks.prisma.connectedAccount.findMany.mockImplementation((args: { where?: { provider?: unknown } }) =>
      Promise.resolve(isPfmWhere(args) ? [{ campaignId: "campB" }] : []),
    );

    const res = await GET();
    const body = await res.json();
    expect(body.account).toBeNull();
    // PFM account is in org B → not scoped → no PFM_ONLY hint leaks.
    expect(body.providerLimitation).toBeUndefined();
  });

  it("flags PFM_ONLY when M's PFM IG account IS in the bound org", async () => {
    viewingAs(ORG_A);
    mocks.prisma.connectedAccount.findMany.mockImplementation((args: { where?: { provider?: unknown } }) =>
      Promise.resolve(isPfmWhere(args) ? [{ campaignId: "campA" }] : []),
    );

    const res = await GET();
    const body = await res.json();
    expect(body.account).toBeNull();
    expect(body.providerLimitation).toBe("PFM_ONLY");
  });

  it("self-session (not impersonating) is byte-identical: serves the FIRST account via findFirst, no scope resolver", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET();
    const body = await res.json();
    expect(body.account.username).toBe("handle-B");
    expect(mocks.prisma.connectedAccount.findFirst).toHaveBeenCalled();
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });
});
