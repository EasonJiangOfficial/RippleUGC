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
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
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
});
