/**
 * GET /api/campaigns/[id] — impersonation cross-tenant scope (VIEW-AS wave A / A2).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. The findFirst is `where: { id, userId: M }`, so M's brand-B
 * campaign detail (full pay config, connected-account identifiers, scheduled
 * content) would legitimately load. The canonical guard admits the campaign iff
 * its owning org === scopeOrgId — brand tenant, or a standalone-master replica
 * whose master belongs to that org; 404 otherwise (never reveal a foreign id).
 *
 * Non-impersonated self-access is byte-identical (gated on impersonating).
 *
 * All Prisma is mocked. SIM-VS-LIVE: proves the FILTER logic, NOT live Prisma
 * projection or real cookie/session resolution.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    // Whole-campaign "Scheduled" stat count (the tile no longer derives it
    // from the paginated scheduledPosts slice). Resolves 0 by default.
    // `findMany` (2026-08-02): the post LIST left the relation include and is
    // now two capped legs (actionable rows first) run after the tenant guard —
    // see lib/campaigns/scheduled-post-window.ts. The F2 reassignment test
    // below stubs it with a predicate-honouring implementation; the SCOPE
    // predicate rides on those legs now, not on the campaign include.
    scheduledPost: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
    },
    connectedAccount: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: (...args: unknown[]) => mocks.resolveActingUserId(...args),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (k: string) => `https://public/${k}` }));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { GET } from "@/app/api/campaigns/[id]/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const CAMPAIGN_ID = "camp-1";

/**
 * Faithful stand-in for Prisma's relation filter on the r4 account-scope predicate
 * `{ userId, campaign: { OR: [{ brandId }, { brandId: null, masterCampaignId: { in } }] } }`,
 * evaluated against an account's CURRENT campaign tenant. Absent → row survives.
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

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function reqGet() {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`);
}

/** Every credential/secret column that must NEVER reach the client. */
const CREDENTIAL_KEYS = [
  "accessToken",
  "refreshToken",
  "pageAccessToken",
  "browserCookies",
  "proxyUrl",
  "fingerprintSeed",
];

/** A full ConnectedAccount row (secrets included) — projected via `select`. */
const FULL_ACCOUNT: Record<string, unknown> = {
  id: "acct-1",
  platform: "TIKTOK",
  username: "creator",
  platformUserId: "tt-1",
  provider: "POST_FOR_ME",
  tokenExpiresAt: null,
  needsReauthAt: null,
  cookieLinkedAt: null,
  cookieExpiresAt: null,
  autoWarmup: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  accessToken: "ENC_ACCESS_ciphertext",
  refreshToken: "ENC_REFRESH_ciphertext",
  pageAccessToken: "ENC_PAGE_ciphertext",
  browserCookies: "ENC_COOKIES_json",
  proxyUrl: "http://user:secretpass@proxy:8080",
  fingerprintSeed: "fp-seed-secret",
};

function projectAccount(node: unknown): Record<string, unknown> {
  if (node === true) return { ...FULL_ACCOUNT };
  const select = (node as { select?: Record<string, unknown> })?.select;
  if (!select) return { ...FULL_ACCOUNT };
  const out: Record<string, unknown> = {};
  for (const [k, want] of Object.entries(select)) {
    if (want) out[k] = FULL_ACCOUNT[k];
  }
  return out;
}

/** Build the campaign findFirst mock, honoring the connectedAccounts select. */
function stubCampaign(overrides: {
  brandId: string | null;
  masterCampaignId?: string | null;
  withAccount?: boolean;
}) {
  mocks.prisma.campaign.findFirst.mockImplementation(
    (args: {
      include?: { connectedAccounts?: unknown };
    }) =>
      Promise.resolve({
        id: CAMPAIGN_ID,
        userId: MEMBER,
        brandId: overrides.brandId,
        masterCampaignId: overrides.masterCampaignId ?? null,
        logo: null,
        paymentPerVideo: new Prisma.Decimal("12.5"),
        cpmRate: null,
        brand: null,
        connectedAccounts: overrides.withAccount
          ? [projectAccount(args?.include?.connectedAccounts)]
          : [],
        scheduledPosts: [],
        _count: { scheduledPosts: 0, connectedAccounts: 0 },
      }),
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
  // connectedAccountScopeWhere() runs under impersonation: its
  // resolveScopeOwnedMasterIds replica query returns [] here (no brandId-null
  // replicas), so the targets predicate resolves to the direct-brand relation
  // filter and the pre-existing tests (all with scheduledPosts: []) are
  // unaffected. The reassignment test below overrides these with real fixtures.
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
});

describe("GET /api/campaigns/[id] — impersonation tenant scope", () => {
  it("404s a leader (bound to org A) viewing M for a brand-B campaign — no pay config leaks", async () => {
    viewingAs(ORG_A);
    stubCampaign({ brandId: ORG_B });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ error: "Not found" });
    // The confidential pay config ($12.5) never appears.
    expect(JSON.stringify(body)).not.toContain("12.5");
  });

  it("allows a branded replica whose brand IS the bound org: 200 + full config", async () => {
    viewingAs(ORG_A);
    stubCampaign({ brandId: ORG_A });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.paymentPerVideo).toBe(12.5);
  });

  it("allows a STANDALONE-master replica (brandId null) whose master's owner IS the bound org: 200", async () => {
    viewingAs(ORG_A);
    stubCampaign({ brandId: null, masterCampaignId: "master-A" });
    // Standalone master owned by ORG_A via userId (brandId null).
    mocks.prisma.campaign.findUnique.mockResolvedValue({
      brandId: null,
      userId: ORG_A,
    });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
  });

  it("404s a standalone-master replica whose master belongs to a FOREIGN org", async () => {
    viewingAs(ORG_A);
    stubCampaign({ brandId: null, masterCampaignId: "master-B" });
    mocks.prisma.campaign.findUnique.mockResolvedValue({
      brandId: ORG_B,
      userId: "owner-B",
    });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
  });

  it("404s a plain personal campaign (brandId null, no master) — no org controls it", async () => {
    viewingAs(ORG_A);
    stubCampaign({ brandId: null, masterCampaignId: null });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    // The master resolver is never consulted for a masterless personal campaign.
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("404s a DANGLING replica whose master no longer exists (fail closed)", async () => {
    viewingAs(ORG_A);
    stubCampaign({ brandId: null, masterCampaignId: "ghost" });
    mocks.prisma.campaign.findUnique.mockResolvedValue(null); // master deleted

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
  });

  it("CURRENT BEHAVIOR (CONCERN logged): an ARCHIVED master still authorizes its replica — archivedAt is not consulted", async () => {
    viewingAs(ORG_A);
    stubCampaign({ brandId: null, masterCampaignId: "master-A-archived" });
    // The guard selects only { brandId, userId } — archive state is invisible to
    // it, so an archived master owned by the bound org STILL admits (allowed).
    mocks.prisma.campaign.findUnique.mockResolvedValue({
      brandId: null,
      userId: ORG_A,
    });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
  });

  it("credential sentinel: an ALLOWED impersonation response serializes NO account secret", async () => {
    viewingAs(ORG_A);
    stubCampaign({ brandId: ORG_A, withAccount: true });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const serialized = JSON.stringify(await res.json());
    for (const key of CREDENTIAL_KEYS) {
      expect(serialized).not.toContain(key);
    }
    expect(serialized).not.toContain("secretpass");
    expect(serialized).not.toContain("ENC_ACCESS_ciphertext");
  });

  it("self-session (not impersonating) is byte-identical: a brand-B campaign still loads, guard never runs", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    stubCampaign({ brandId: ORG_B });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.paymentPerVideo).toBe(12.5);
    // The tenant guard never resolves a master off-impersonation.
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  // ── Reassignment escape (codex FINAL F2) ─────────────────────────────────
  // The parent campaign is owned by the bound org, but one of its posts' targets
  // is on a connectedAccount REASSIGNED to a foreign org after the guard passed.
  // The targets relation is constrained to the acting user's in-scope account id
  // set, so the reassigned target (its connectedAccountId, handle, platformPostId,
  // privacy flag, publishing metadata) never serializes.
  it("F2: a reassigned foreign target under an allowed campaign is NOT serialized", async () => {
    viewingAs(ORG_A);
    // Acting user M owns the campaign; it is owned by the bound org A. M has no
    // brandId-null replicas → resolveScopeOwnedMasterIds returns [].
    mocks.prisma.campaign.findMany.mockResolvedValue([]);
    // acct-good is on an org-A campaign; acct-foreign was reassigned to org B.
    const accountCampaign: Record<string, { brandId: string | null; masterCampaignId: string | null }> = {
      "acct-good": { brandId: ORG_A, masterCampaignId: null },
      "acct-foreign": { brandId: ORG_B, masterCampaignId: null },
    };
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: MEMBER,
      brandId: ORG_A,
      masterCampaignId: null,
      logo: null,
      paymentPerVideo: new Prisma.Decimal("12.5"),
      cpmRate: null,
      brand: null,
      connectedAccounts: [],
      _count: { scheduledPosts: 1, connectedAccounts: 0 },
    });
    // The post LIST is now its own capped query (2026-08-02) and the r4 target
    // scope predicate rides on ITS include, so that is where the predicate has
    // to be honored. `findMany` reproduces Prisma's real behavior: the relation
    // filter is applied to the targets it returns. The predicate MUST be
    // spread into BOTH legs — this stub is leg-agnostic on purpose, so a fix
    // that scoped only one leg would still leak here via the other.
    mocks.prisma.scheduledPost.findMany.mockImplementation((args: {
      where?: { status?: { in?: string[]; notIn?: string[] } };
      include?: { targets?: { where?: { connectedAccount?: Parameters<typeof passesAccountScope>[0] } } };
    }) => {
      const caWhere = args?.include?.targets?.where?.connectedAccount;
      const rawTargets = [
        {
          id: "t-good",
          connectedAccountId: "acct-good",
          platformPostId: "GOOD_PPID",
          tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
          connectedAccount: { platform: "TIKTOK", username: "good_handle" },
        },
        {
          id: "t-foreign",
          connectedAccountId: "acct-foreign",
          platformPostId: "FOREIGN_PPID",
          tiktokPrivacyLevel: "SELF_ONLY",
          connectedAccount: { platform: "TIKTOK", username: "foreign_handle" },
        },
      ];
      // predicate absent (regression) → passesAccountScope true → foreign leaks → RED.
      const keptTargets = rawTargets.filter((t) =>
        passesAccountScope(caWhere, accountCampaign[t.connectedAccountId]),
      );
      // The single fixture row is SCHEDULED, so it belongs to the actionable
      // leg; the finished leg returns nothing.
      const wantsFinished = Boolean(args?.where?.status?.in);
      return Promise.resolve(
        wantsFinished
          ? []
          : [
              {
                id: "sp-1",
                status: "SCHEDULED",
                scheduledAt: new Date("2026-05-01T00:00:00Z"),
                video: null,
                targets: keptTargets,
              },
            ],
      );
    });
    mocks.prisma.scheduledPost.count.mockResolvedValue(1);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const serialized = JSON.stringify(await res.json());
    // The in-scope target survives; the reassigned foreign one is gone entirely.
    expect(serialized).toContain("good_handle");
    expect(serialized).not.toContain("foreign_handle");
    expect(serialized).not.toContain("acct-foreign");
    expect(serialized).not.toContain("FOREIGN_PPID");
    expect(serialized).not.toContain("SELF_ONLY");
    // r4: scope is now a RELATION predicate embedded on the targets read (no
    // separate materialized account-id query), so the foreign target is excluded
    // by the live account→campaign JOIN — proven by the absence checks above.
    // connectedAccount.findMany is NO LONGER called for account-scope resolution.
    expect(mocks.prisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });
});
