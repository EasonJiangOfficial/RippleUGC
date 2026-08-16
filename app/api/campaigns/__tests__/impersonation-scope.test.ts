/**
 * GET /api/campaigns — impersonation cross-tenant scope (LANE P1 + R2 hardening).
 *
 * Threat model: leader L runs org A. Member M ALSO belongs to brand B. L uses
 * read-only "View as M". Because the acting id is M, the `where: { userId: M }`
 * query legitimately returns EVERY M campaign — including M's brand-B rows and
 * their per-video pay. The tenant guard admits ONLY campaigns OWNED by the org
 * the "View as" session is BOUND to (`scopeOrgId`, the cookie's leaderId) — NOT
 * every brand the impersonator happens to manage (R2-1: a multi-org leader must
 * not reach M's OTHER-org data) — and correctly ADMITS standalone-master
 * replicas (brandId null) whose master belongs to that org (R2-2: those are
 * legitimately shared community-program campaigns, not a leak).
 *
 * Non-impersonated self-access stays byte-identical (the filter is gated on
 * impersonating === true) — asserted here too.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const mainCampaignsMock = vi.fn();
const masterRowsMock = vi.fn();
const resolveDisplayImageMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => ({ userId: "leader-L", error: null }),
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));

vi.mock("@/lib/plan", () => ({
  canCreateCampaign: vi.fn(),
  incrementCampaignUsage: vi.fn(),
}));

vi.mock("@/lib/guards", () => ({
  requireNonEmptyString: vi.fn(),
}));

vi.mock("@/lib/money", () => ({
  toNumOrNull: (v: unknown) => (v == null ? null : Number(v)),
}));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null | undefined) => resolveDisplayImageMock(v),
}));

const orgTypeMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ orgType: "BRAND" }),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      // The route's main list AND the session-scope master-owner resolution both
      // hit prisma.campaign.findMany. Branch on the master-resolution shape
      // (`where.id.in`) so each gets its own fixture.
      findMany: (a: { where?: { id?: { in?: string[] } } }) =>
        a?.where?.id?.in ? masterRowsMock(a) : mainCampaignsMock(a),
    },
    user: { findUnique: (...a: unknown[]) => orgTypeMock(...a) },
  },
}));

import { GET } from "../route";

const LEADER = "leader-L";
const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

function getReq(url = "http://localhost/api/campaigns"): NextRequest {
  return new NextRequest(url, { method: "GET" });
}

/** Campaign fixture shaped as the GET route selects/includes it. */
function campaign(overrides: Record<string, unknown>) {
  return {
    name: "C",
    color: "#000",
    logo: null,
    paymentPerVideo: null,
    masterCampaignId: null,
    connectedAccounts: [],
    brand: null,
    driveWatchFolder: null,
    _count: { scheduledPosts: 0 },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  orgTypeMock.mockResolvedValue({ orgType: "BRAND" });
  resolveDisplayImageMock.mockResolvedValue(null);
  masterRowsMock.mockResolvedValue([]);
  // Default: leader L is viewing-as member M, bound to org A (owner login here,
  // so the bound org id === leaderId === the session user id).
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: LEADER,
    scopeOrgId: ORG_A,
    impersonating: true,
    error: null,
  });
});

describe("GET /api/campaigns — impersonation tenant scope", () => {
  it("R2-1: excludes M's OTHER-org campaign (and its paymentPerVideo) — only the bound org survives", async () => {
    mainCampaignsMock.mockResolvedValue([
      campaign({
        id: "campA",
        userId: MEMBER,
        brandId: ORG_A,
        name: "Brand A Program",
        paymentPerVideo: "12.5",
      }),
      // M's brand-B campaign — confidential to B; MUST NOT leak to L even if L
      // ALSO manages B, because the "View as" session is bound to org A only.
      campaign({
        id: "campB",
        userId: MEMBER,
        brandId: ORG_B,
        name: "Brand B Program",
        paymentPerVideo: "999",
      }),
      // M's personal (brandId null, no master) campaign — no org controls it.
      campaign({
        id: "campPersonal",
        userId: MEMBER,
        brandId: null,
        name: "M Solo",
        paymentPerVideo: "7",
      }),
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();

    const ids = body.map((c: { id: string }) => c.id);
    expect(ids).toEqual(["campA"]);
    expect(ids).not.toContain("campB");
    expect(ids).not.toContain("campPersonal");

    // Brand-B's confidential pay ($999) appears NOWHERE in the serialized payload.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("999");
    expect(serialized).not.toContain("Brand B Program");
    expect(body[0].paymentPerVideo).toBe(12.5);
  });

  it("R2-2: ADMITS a branded replica AND a standalone-master replica of the bound org; DENIES personal + foreign-master replicas", async () => {
    // masterA is a STANDALONE master (brandId null) owned by ORG_A via its
    // userId — the exact shape the brief's literal `master.brandId === scopeOrgId`
    // would WRONGLY reject. masterForeign is owned by ORG_B.
    masterRowsMock.mockResolvedValue([
      { id: "masterA", brandId: null, userId: ORG_A },
      { id: "masterForeign", brandId: null, userId: ORG_B },
    ]);
    mainCampaignsMock.mockResolvedValue([
      // Brand-linked replica of ORG_A (brandId set) → admitted via brand tenant.
      campaign({
        id: "rep1",
        userId: MEMBER,
        brandId: ORG_A,
        masterCampaignId: "masterBranded",
        name: "Branded Replica",
      }),
      // Standalone-master replica whose master belongs to ORG_A → admitted.
      campaign({
        id: "rep2",
        userId: MEMBER,
        brandId: null,
        masterCampaignId: "masterA",
        name: "Community Program Replica",
      }),
      // Plain personal campaign (no master) → denied.
      campaign({
        id: "rep3",
        userId: MEMBER,
        brandId: null,
        masterCampaignId: null,
        name: "Personal",
      }),
      // Standalone replica whose master belongs to a FOREIGN org → denied.
      campaign({
        id: "rep4",
        userId: MEMBER,
        brandId: null,
        masterCampaignId: "masterForeign",
        name: "Foreign Program Replica",
      }),
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.map((c: { id: string }) => c.id)).toEqual(["rep1", "rep2"]);
    // The master-owner query only ran for the brandId-null replicas (rep2/rep4).
    const masterArgs = masterRowsMock.mock.calls[0][0];
    expect(masterArgs.where.id.in.sort()).toEqual(["masterA", "masterForeign"]);
    expect(JSON.stringify(body)).not.toContain("Foreign Program Replica");
  });

  it("returns EMPTY when NONE of the viewed member's campaigns belong to the bound org", async () => {
    mainCampaignsMock.mockResolvedValue([
      campaign({ id: "campB", userId: MEMBER, brandId: ORG_B, name: "Foreign" }),
    ]);

    const res = await GET(getReq());
    const body = await res.json();
    expect(body).toEqual([]);
  });

  it("does NOT scope when not impersonating — a normal creator sees ALL their own campaigns unchanged", async () => {
    // Byte-identical self-access rail: filter is gated on impersonating === true.
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    mainCampaignsMock.mockResolvedValue([
      campaign({ id: "campA", userId: MEMBER, brandId: ORG_A, name: "A", paymentPerVideo: "12.5" }),
      campaign({ id: "campB", userId: MEMBER, brandId: ORG_B, name: "B", paymentPerVideo: "999" }),
      campaign({ id: "campPersonal", userId: MEMBER, brandId: null, name: "Solo", paymentPerVideo: "7" }),
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    // The creator sees BOTH brands' data + their personal campaign, unchanged.
    expect(body.map((c: { id: string }) => c.id)).toEqual([
      "campA",
      "campB",
      "campPersonal",
    ]);
    expect(body[1].paymentPerVideo).toBe(999);
    // The session-scope guard never runs off-impersonation → no master lookup.
    expect(masterRowsMock).not.toHaveBeenCalled();
  });

  it("community View-as admits the creator's personal campaign and still hides other-org", async () => {
    const COMMUNITY = "community-1";
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: LEADER,
      scopeOrgId: COMMUNITY,
      impersonating: true,
      error: null,
    });
    orgTypeMock.mockResolvedValue({ orgType: "COMMUNITY" });
    mainCampaignsMock.mockResolvedValue([
      campaign({
        id: "campCommunity",
        userId: MEMBER,
        brandId: COMMUNITY,
        name: "Community Program",
      }),
      campaign({
        id: "campPersonal",
        userId: MEMBER,
        brandId: null,
        name: "M Solo",
      }),
      campaign({
        id: "campB",
        userId: MEMBER,
        brandId: ORG_B,
        name: "Brand B Program",
        paymentPerVideo: "999",
      }),
    ]);

    const res = await GET(getReq());
    const body = await res.json();
    expect(body.map((c: { id: string }) => c.id)).toEqual([
      "campCommunity",
      "campPersonal",
    ]);
    expect(JSON.stringify(body)).not.toContain("Brand B Program");
    expect(JSON.stringify(body)).not.toContain("999");
  });
});
