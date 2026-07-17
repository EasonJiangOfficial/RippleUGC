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

  it("F-sweep: a post whose IG target was REASSIGNED to a foreign account is denied — no decrypt, no IG call", async () => {
    viewingAs(ORG_A);
    // M owns campA (org A); the IG target's account was reassigned to org B, so
    // it is NOT in the acting user's in-scope account set.
    mocks.prisma.campaign.findMany.mockImplementation((args: { where?: { userId?: string; id?: { in?: string[] } } }) =>
      Promise.resolve(
        args?.where?.userId
          ? [TENANT.campA]
          : (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
    );
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([{ id: "acc-good" }]);
    // findFirst honors the targets where: the reassigned account (acc-foreign) is
    // filtered out, so the post surfaces with ZERO IG targets.
    mocks.prisma.scheduledPost.findFirst.mockImplementation((args: {
      select?: { targets?: { where?: { connectedAccountId?: { in?: string[] } } } };
    }) => {
      const allowed = args?.select?.targets?.where?.connectedAccountId?.in;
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
      const kept = allowed
        ? rawTargets.filter((t) => allowed.includes(t.connectedAccountId))
        : rawTargets; // predicate absent (regression) → foreign target survives
      return Promise.resolve({ id: "post-1", status: "PUBLISHED", campaignId: "campA", targets: kept });
    });

    const res = await GET(_req, ctx());
    expect(res.status).toBe(404);
    // The foreign account's token is never decrypted and the IG API never called.
    expect(mocks.decrypt).not.toHaveBeenCalled();
    expect(mocks.fetchMediaInsights).not.toHaveBeenCalled();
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
