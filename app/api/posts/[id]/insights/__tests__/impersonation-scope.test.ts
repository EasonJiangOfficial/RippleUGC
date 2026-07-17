/**
 * GET /api/posts/[id]/insights — impersonation cross-tenant scope (VIEW-AS wave
 * A / A3). A leader "viewing as" M may not read IG insights for a post whose
 * campaign is owned by ANOTHER brand M belongs to; a campaignless post is denied
 * (fail-closed). 404 hides existence. Also a credential sentinel: the response
 * `{ insights }` never carries the account accessToken (used server-side only).
 *
 * Non-impersonated self-access is byte-identical. Real scopeControlledCampaignIds
 * runs against mocked Prisma. SIM-VS-LIVE: filter logic only; the real IG Graph
 * call is mocked.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    scheduledPost: { findFirst: vi.fn() },
    platformPost: { findFirst: vi.fn() },
    campaign: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
  },
  decrypt: vi.fn((_v: string) => "DECRYPTED_TOKEN"),
  fetchMediaInsights: vi.fn(),
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (v: string) => mocks.decrypt(v) }));
vi.mock("@/lib/instagram/insights", () => ({
  fetchMediaInsights: (...a: unknown[]) => mocks.fetchMediaInsights(...a),
}));

import { GET } from "@/app/api/posts/[id]/insights/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const SECRET_TOKEN = "ENC_ACCESS_ciphertext";

function ctx() {
  return { params: Promise.resolve({ id: "post-1" }) };
}
const _req = new Request("http://localhost/api/posts/post-1/insights");

/**
 * Faithful stand-in for Prisma's relation filter on the r4 account-scope predicate
 * `{ userId, campaign: { OR: [{ brandId }, { brandId: null, masterCampaignId: { in } }] } }`.
 * Decides whether a child (target) survives, given its account's CURRENT campaign
 * tenant. Absent predicate (self / not impersonating) → row survives. This is what
 * makes the reassignment atomic: the account's campaign is read AT match time, so a
 * reassigned account's stale id can never resurrect it.
 */
function passesAccountScope(
  connectedAccountWhere:
    | { campaign?: { OR?: Array<{ brandId?: string | null; masterCampaignId?: { in?: string[] } }> } }
    | undefined,
  accountCampaign: { brandId: string | null; masterCampaignId: string | null } | null,
): boolean {
  const campWhere = connectedAccountWhere?.campaign;
  if (!campWhere) return true;
  return (campWhere.OR ?? []).some((b) => {
    if (b.masterCampaignId?.in !== undefined) {
      return (
        accountCampaign?.brandId == null &&
        b.masterCampaignId.in.includes(accountCampaign?.masterCampaignId as string)
      );
    }
    return accountCampaign != null && accountCampaign.brandId === b.brandId;
  });
}

/** A post owned by M attached to `campaignId`, with one published IG target. */
function stubPost(campaignId: string | null) {
  mocks.prisma.scheduledPost.findFirst.mockResolvedValue({
    id: "post-1",
    status: "PUBLISHED",
    campaignId,
    targets: [
      {
        platformPostId: "ig-media-1",
        status: "PUBLISHED",
        connectedAccount: {
          id: "acc-1",
          platformUserId: "ig-user-1",
          accessToken: SECRET_TOKEN,
        },
      },
    ],
  });
}

const TENANT: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.platformPost.findFirst.mockResolvedValue({ mediaType: "REELS" });
  mocks.fetchMediaInsights.mockResolvedValue({ reach: 10, views: 20 });
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve(
        (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
  );
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
});

function viewingAs(scopeOrgId: string) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}

describe("GET /api/posts/[id]/insights — impersonation tenant scope", () => {
  it("404s a foreign-org post; never decrypts a token or calls the IG API", async () => {
    viewingAs(ORG_A);
    stubPost("campB");

    const res = await GET(_req, ctx());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Post not found");
    expect(mocks.decrypt).not.toHaveBeenCalled();
    expect(mocks.fetchMediaInsights).not.toHaveBeenCalled();
  });

  it("404s a campaignless post under impersonation (fail-closed)", async () => {
    viewingAs(ORG_A);
    stubPost(null);

    const res = await GET(_req, ctx());
    expect(res.status).toBe(404);
    expect(mocks.fetchMediaInsights).not.toHaveBeenCalled();
  });

  it("serves insights for a bound-org post — and the response carries NO account token (sentinel)", async () => {
    viewingAs(ORG_A);
    stubPost("campA");

    const res = await GET(_req, ctx());
    expect(res.status).toBe(200);
    const serialized = JSON.stringify(await res.json());
    expect(serialized).not.toContain(SECRET_TOKEN);
    expect(serialized).not.toContain("accessToken");
    expect(serialized).toContain("reach");
  });

  it("F-sweep / TOCTOU (r4): a post whose IG target's account was REASSIGNED to a foreign campaign is denied atomically — no decrypt, no IG call", async () => {
    viewingAs(ORG_A);
    // M owns campA (org A). The IG target's account (acc-foreign) has ALREADY been
    // reassigned to an org-B campaign by the time the child read runs. The r4
    // predicate embeds the account→campaign JOIN on the target read, so the
    // findFirst mock evaluates the CURRENT campaign of each raw target's account:
    // acc-foreign now points at org B → filtered out at match time (no stale-set
    // window). The post surfaces with ZERO IG targets → 404, never a decrypt.
    mocks.prisma.campaign.findMany.mockImplementation((args: { where?: { userId?: string; brandId?: null; masterCampaignId?: unknown; id?: { in?: string[] } } }) =>
      Promise.resolve(
        // resolveScopeOwnedMasterIds' replica query (userId + brandId:null) → M has
        // no brandId-null replicas → no owned standalone masters.
        args?.where?.brandId === null
          ? []
          : (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
    );
    // acc-foreign's CURRENT campaign is org B (the reassignment target).
    const foreignAccountCampaign = { brandId: ORG_B, masterCampaignId: null };
    mocks.prisma.scheduledPost.findFirst.mockImplementation((args: {
      select?: { targets?: { where?: { connectedAccount?: Parameters<typeof passesAccountScope>[0] } } };
    }) => {
      const caWhere = args?.select?.targets?.where?.connectedAccount;
      const rawTargets = [
        {
          platformPostId: "ig-media-1",
          status: "PUBLISHED",
          connectedAccountId: "acc-foreign",
          connectedAccount: {
            id: "acc-foreign",
            platformUserId: "ig-user-foreign",
            accessToken: SECRET_TOKEN,
          },
        },
      ];
      // predicate absent (regression) → passesAccountScope returns true → foreign
      // target survives → route would decrypt → test goes RED (mutation guard).
      const kept = rawTargets.filter(() =>
        passesAccountScope(caWhere, foreignAccountCampaign),
      );
      return Promise.resolve({ id: "post-1", status: "PUBLISHED", campaignId: "campA", targets: kept });
    });

    const res = await GET(_req, ctx());
    expect(res.status).toBe(404);
    // The foreign account's token is never decrypted and the IG API never called.
    expect(mocks.decrypt).not.toHaveBeenCalled();
    expect(mocks.fetchMediaInsights).not.toHaveBeenCalled();
  });

  it("F-sweep positive control: a target whose account is STILL on the bound org's campaign serves insights (predicate is not over-restrictive)", async () => {
    viewingAs(ORG_A);
    mocks.prisma.campaign.findMany.mockImplementation((args: { where?: { brandId?: null; id?: { in?: string[] } } }) =>
      Promise.resolve(
        args?.where?.brandId === null
          ? []
          : (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
    );
    // The IG target's account is on campA (brandId ORG_A) — in scope.
    const inScopeCampaign = { brandId: ORG_A, masterCampaignId: null };
    mocks.prisma.scheduledPost.findFirst.mockImplementation((args: {
      select?: { targets?: { where?: { connectedAccount?: Parameters<typeof passesAccountScope>[0] } } };
    }) => {
      const caWhere = args?.select?.targets?.where?.connectedAccount;
      const rawTargets = [
        {
          platformPostId: "ig-media-1",
          status: "PUBLISHED",
          connectedAccountId: "acc-good",
          connectedAccount: {
            id: "acc-good",
            platformUserId: "ig-user-good",
            accessToken: SECRET_TOKEN,
          },
        },
      ];
      const kept = rawTargets.filter(() =>
        passesAccountScope(caWhere, inScopeCampaign),
      );
      return Promise.resolve({ id: "post-1", status: "PUBLISHED", campaignId: "campA", targets: kept });
    });

    const res = await GET(_req, ctx());
    expect(res.status).toBe(200);
    expect(mocks.decrypt).toHaveBeenCalled();
    expect(mocks.fetchMediaInsights).toHaveBeenCalled();
  });

  it("self-session (not impersonating) is byte-identical: foreign-brand post still serves, no scope resolver", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    stubPost("campB");

    const res = await GET(_req, ctx());
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });
});
