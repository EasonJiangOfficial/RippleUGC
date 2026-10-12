/**
 * Regression test for the "Daily Video Target reverts after refresh" bug.
 *
 * Root cause: getOrCreateBrandCampaign (lib/brand-campaign.ts) resolves the
 * brand's singleton program campaign via
 *   prisma.campaign.findFirst({ where: { brandId, userId: brandId }, orderBy: { createdAt: "asc" } })
 * with NO secondary sort key. A brand can end up with more than one
 * Campaign row where userId === brandId === brandId (there is no unique
 * constraint on that pair — see prisma/schema.prisma Campaign model — and
 * several settings-page widgets, e.g. PayoutCycleCard and ApprovalModeCard,
 * independently call GET /api/brand/campaign on mount, each running
 * getOrCreateBrandCampaign's non-atomic check-then-create, so a brand-new
 * account can end up with duplicate rows that share (or nearly share) the
 * same createdAt).
 *
 * When two such rows tie on createdAt, ORDER BY with no fully-specifying
 * secondary key does not guarantee the same row is returned on every
 * invocation (this is standard SQL semantics for ties, not Prisma-specific).
 * So a PATCH that updates row A's dailyVideos can be immediately followed by
 * a GET whose identical query resolves to row B instead — silently
 * "reverting" to row B's untouched value.
 *
 * This test fakes prisma.campaign.findFirst genuinely honoring the `orderBy`
 * clause it's given (including whether it includes a full/unique secondary
 * key), so it is RED against the current query shape and GREEN once
 * getOrCreateBrandCampaign's orderBy includes a deterministic `id` tiebreaker.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(async () => []),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    brandMembership: { count: vi.fn(async () => 0) },
    scheduledPost: { count: vi.fn(async () => 0) },
    postTarget: { aggregate: vi.fn(async () => ({ _sum: { viewCount: 0 } })) },
    payment: { aggregate: vi.fn(async () => ({ _sum: { amount: 0 } })) },
    brandTeamMember: { findMany: vi.fn(async () => []) },
  },
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

import { GET, PATCH } from "@/app/api/brand/campaign/route";
import { NextRequest } from "next/server";

function req(method: string, body?: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/campaign", {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
      : {}),
  });
}

interface FakeCampaignRow {
  id: string;
  brandId: string;
  userId: string;
  name: string;
  color: string | null;
  description: string | null;
  defaultHashtags: string | null;
  dailyVideos: number;
  createdAt: Date;
  [key: string]: unknown;
}

/**
 * A minimal in-memory campaign table + findFirst/findUnique/update that
 * genuinely honor `where` and `orderBy`, so the fix (adding a deterministic
 * `id` tiebreaker to getOrCreateBrandCampaign's orderBy) is what makes this
 * test pass — not a canned mock response.
 */
function makeFakeCampaignStore(rows: FakeCampaignRow[]) {
  let tieFlip = false; // alternates which "duplicate" a tied ORDER BY resolves to

  function matches(row: FakeCampaignRow, where: Record<string, unknown> = {}) {
    return Object.entries(where).every(([k, v]) => {
      if (k === "NOT") return true; // uniqueness-exclusion checks, unused here
      return row[k] === v;
    });
  }

  const findFirst = vi.fn(
    async (args: { where?: Record<string, unknown>; orderBy?: unknown } = {}) => {
      const where = args.where ?? {};
      if ("NOT" in where) return null; // active-name uniqueness check: no duplicate
      const candidates = rows.filter((r) => matches(r, where));
      if (candidates.length === 0) return null;

      const orderBy = args.orderBy;
      const orderByList = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
      const hasIdTiebreak = orderByList.some(
        (o) => o && typeof o === "object" && "id" in (o as Record<string, unknown>),
      );

      const sorted = [...candidates].sort((a, b) => {
        const byCreated = a.createdAt.getTime() - b.createdAt.getTime();
        if (byCreated !== 0) return byCreated;
        if (hasIdTiebreak) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        // No full tiebreaker in the query: for a genuine tie, real Postgres
        // does not guarantee the same row wins across separate query
        // executions. Model that instability explicitly rather than relying
        // on incidental JS Array#sort stability.
        tieFlip = !tieFlip;
        return tieFlip ? -1 : 1;
      });
      return sorted[0];
    },
  );

  const findUnique = vi.fn(async (args: { where: { id: string } }) => {
    return rows.find((r) => r.id === args.where.id) ?? null;
  });

  const update = vi.fn(
    async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = rows.find((r) => r.id === args.where.id);
      if (!row) throw new Error("row not found");
      Object.assign(row, args.data);
      return row;
    },
  );

  return { findFirst, findUnique, update };
}

describe("Daily Video Target: save then reload must not revert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  });

  it("GET after refresh still reflects the value PATCH just wrote, even when the brand has a duplicate campaign row tied on createdAt", async () => {
    const tiedCreatedAt = new Date("2026-07-01T00:00:00.000Z");
    const rowA: FakeCampaignRow = {
      id: "camp-a",
      brandId: "brand-1",
      userId: "brand-1",
      name: "Acme",
      color: "#111111",
      description: null,
      defaultHashtags: null,
      dailyVideos: 1,
      createdAt: tiedCreatedAt,
    };
    const rowB: FakeCampaignRow = {
      id: "camp-b",
      brandId: "brand-1",
      userId: "brand-1",
      name: "Acme (dup)",
      color: "#111111",
      description: null,
      defaultHashtags: null,
      dailyVideos: 1,
      createdAt: tiedCreatedAt,
    };

    const store = makeFakeCampaignStore([rowA, rowB]);
    mocks.prisma.campaign.findFirst.mockImplementation(store.findFirst);
    mocks.prisma.campaign.findUnique.mockImplementation(store.findUnique);
    mocks.prisma.campaign.update.mockImplementation(store.update);

    // Save: brand sets Daily Video Target 1 -> 3.
    const patchRes = await PATCH(req("PATCH", { dailyVideos: 3 }));
    expect(patchRes.status).toBe(200);
    const patchBody = await patchRes.json();
    expect(patchBody.dailyVideos).toBe(3);

    // Refresh: a brand-new GET request re-resolves the brand's campaign from
    // scratch, using the exact same under-specified query.
    const getRes = await GET(req("GET"));
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.dailyVideos).toBe(3);
  });
});

describe("Default hashtags: @mentions are kept and never count toward the 5", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  });

  it("stores @mentions as typed, #-prefixes bare words and caps only the hashtags", async () => {
    const row: FakeCampaignRow = {
      id: "camp-a",
      brandId: "brand-1",
      userId: "brand-1",
      name: "Acme",
      color: "#111111",
      description: null,
      defaultHashtags: null,
      dailyVideos: 1,
      createdAt: new Date("2026-07-01T00:00:00.000Z"),
    };
    const store = makeFakeCampaignStore([row]);
    mocks.prisma.campaign.findFirst.mockImplementation(store.findFirst);
    mocks.prisma.campaign.findUnique.mockImplementation(store.findUnique);
    mocks.prisma.campaign.update.mockImplementation(store.update);

    const res = await PATCH(
      req("PATCH", { defaultHashtags: "#a @nike b #c #d #e #f @adidas" }),
    );
    expect(res.status).toBe(200);
    // Before: "@nike" became "#@nike", counted toward 5, and pushed "#e" out.
    expect(row.defaultHashtags).toBe("#a @nike #b #c #d #e @adidas");
  });
});
