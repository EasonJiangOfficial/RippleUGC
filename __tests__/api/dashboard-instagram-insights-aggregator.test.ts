/**
 * GET /api/dashboard/instagram-insights — the widget must skip EVERY aggregator
 * account, not just POST_FOR_ME.
 *
 * The bug: the candidate filter was `provider: { not: "POST_FOR_ME" }` — an
 * exclude-list of one. An OUTSTAND Instagram row stores an encrypted
 * PLACEHOLDER accessToken; it decrypts fine, Graph then rejects it, and the
 * widget showed a permanent error instead of hiding itself.
 *
 * The prisma mock below EVALUATES the `where.provider` clause (`not` / `notIn` /
 * `in` / literal) against fixture rows, so the test exercises the real clause
 * the route builds rather than trusting a canned return value.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  scopeControlledCampaignIds: vi.fn(),
  scopeAdmitsPersonalCampaigns: vi.fn(),
  decrypt: vi.fn((v: string) => v),
  fetchAccountInsights: vi.fn(),
  prisma: {
    connectedAccount: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/community/session-scope", () => ({
  scopeControlledCampaignIds: (o: string, ids: string[]) =>
    mocks.scopeControlledCampaignIds(o, ids),
  scopeAdmitsPersonalCampaigns: (o: string) => mocks.scopeAdmitsPersonalCampaigns(o),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (v: string) => mocks.decrypt(v) }));
vi.mock("@/lib/instagram/insights", () => ({
  fetchAccountInsights: (...a: unknown[]) => mocks.fetchAccountInsights(...a),
}));

import { GET } from "@/app/api/dashboard/instagram-insights/route";

interface Row {
  readonly username: string;
  readonly provider: string;
  readonly campaignId: string | null;
}

function row(username: string, provider: string, campaignId: string | null = "camp1"): Row {
  return { username, provider, campaignId };
}

/** Evaluates just the provider clause shapes this route can build. */
function providerMatches(clause: unknown, provider: string): boolean {
  if (clause === undefined) return true;
  if (typeof clause === "string") return provider === clause;
  const c = clause as { not?: string; notIn?: string[]; in?: string[] };
  if (typeof c.not === "string") return provider !== c.not;
  if (c.notIn) return !c.notIn.includes(provider);
  if (c.in) return c.in.includes(provider);
  return true;
}

function install(rows: readonly Row[]): void {
  const select = (where: { provider?: unknown }) =>
    rows
      .filter((r) => providerMatches(where.provider, r.provider))
      .map((r) => ({
        username: r.username,
        profilePictureUrl: null,
        platformUserId: `pu-${r.username}`,
        accessToken: `outstand:${r.username}`,
        campaignId: r.campaignId,
      }));
  mocks.prisma.connectedAccount.findFirst.mockImplementation(
    async ({ where }: { where: { provider?: unknown } }) => select(where)[0] ?? null,
  );
  mocks.prisma.connectedAccount.findMany.mockImplementation(
    async ({ where }: { where: { provider?: unknown } }) => select(where),
  );
  mocks.prisma.connectedAccount.count.mockImplementation(
    async ({ where }: { where: { provider?: unknown } }) => select(where).length,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: "u1",
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  // A placeholder token reaching Graph returns nothing — the widget's old
  // permanent-error path.
  mocks.fetchAccountInsights.mockResolvedValue(null);
});

describe("the widget hides itself instead of failing on an aggregator account", () => {
  it("reports PFM_ONLY when every Instagram account is OUTSTAND", async () => {
    install([row("outstand_ig", "OUTSTAND")]);

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.providerLimitation).toBe("PFM_ONLY");
    expect(body.account).toBeNull();
    expect(mocks.fetchAccountInsights).not.toHaveBeenCalled();
  });

  it("counts OUTSTAND and POST_FOR_ME together for the PFM_ONLY signal", async () => {
    install([row("pfm_ig", "POST_FOR_ME"), row("outstand_ig", "OUTSTAND")]);

    const body = await (await GET()).json();

    expect(body.providerLimitation).toBe("PFM_ONLY");
  });

  it("picks the direct-Meta account even when an OUTSTAND row sorts first", async () => {
    install([row("outstand_ig", "OUTSTAND"), row("direct_ig", "META_DIRECT")]);
    mocks.fetchAccountInsights.mockResolvedValue({ reach: 5 });

    const body = await (await GET()).json();

    expect(body.account?.username).toBe("direct_ig");
    expect(body.providerLimitation).toBeUndefined();
  });

  it("skips the OUTSTAND row under impersonation too", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: "u1",
      scopeOrgId: "orgA",
      impersonating: true,
      error: null,
    });
    mocks.scopeControlledCampaignIds.mockResolvedValue(new Set(["camp1"]));
    mocks.scopeAdmitsPersonalCampaigns.mockResolvedValue(false);
    install([row("outstand_ig", "OUTSTAND"), row("direct_ig", "META_DIRECT")]);
    mocks.fetchAccountInsights.mockResolvedValue({ reach: 5 });

    const body = await (await GET()).json();

    expect(body.account?.username).toBe("direct_ig");
  });
});
