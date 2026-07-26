/**
 * GET /api/campaigns/joinable/[id] — entry PREVIEW (Resolution B).
 *
 * The join wizard opens on this READ-ONLY preview — ZERO DB writes. This suite
 * pins:
 *   - a capable creator + a joinable master → 200 with the config shaped for
 *     parseWizardCampaign (id = the MASTER id = the finish-commit target;
 *     Decimal money serialized to plain numbers).
 *   - a non-creator account → 403 (no upgradeRequired) → the wizard's
 *     creator-required affordance.
 *   - (e) foreign / hidden (isJoinable false) / nonexistent master → 404 with a
 *     BYTE-IDENTICAL body (the joinable gate excludes all three the same way, so
 *     the preview never reveals which case it was).
 *   - the preview issues NO write (findFirst / findUnique only — no create/update).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const requireSessionMock = vi.fn();
const userFindUniqueMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const campaignCreateMock = vi.fn();
const campaignUpdateMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => userFindUniqueMock(a) },
    campaign: {
      findFirst: (a: unknown) => campaignFindFirstMock(a),
      create: (a: unknown) => campaignCreateMock(a),
      update: (a: unknown) => campaignUpdateMock(a),
    },
  },
}));

import { GET } from "../route";

const SESSION_USER = "creator-1";

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}
function reqFor(id: string) {
  return new Request(`http://localhost/api/campaigns/joinable/${id}`);
}

/** The master store; the findFirst mock applies the real joinable gate to it. */
type Master = Record<string, unknown> & {
  id: string;
  isJoinable: boolean;
  archivedAt: Date | null;
  brandId: string | null;
  isMaster: boolean;
  masterCampaignId: string | null;
  userId: string;
  /** brand.orgType (as the route's `include` loads it) — drives brandSponsored. */
  brand?: { orgType: string | null } | null;
};
let store: Record<string, Master>;

function wireGate() {
  campaignFindFirstMock.mockImplementation(
    (args: { where?: { id?: string } }) => {
      const m = args?.where?.id ? store[args.where.id] : undefined;
      if (!m) return Promise.resolve(null);
      // Mirror the route's WHERE gate: isJoinable + not archived + master shape.
      const passesGate =
        m.isJoinable &&
        m.archivedAt === null &&
        (m.brandId !== null || m.isMaster);
      if (!passesGate) return Promise.resolve(null);
      return Promise.resolve(m);
    },
  );
}

function joinableMaster(over: Partial<Master> = {}): Master {
  return {
    id: "master-a",
    userId: "admin-9",
    brandId: "brand-7",
    isMaster: true,
    masterCampaignId: null,
    archivedAt: null,
    isJoinable: true,
    name: "Acme Open",
    description: "desc",
    color: "#111111",
    defaultHashtags: "#brand #fixed",
    dailyVideos: 4,
    paymentPerVideo: 25,
    basePayMinViews: 1000,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmMinViews: null,
    // The rest of the pay structure. The join wizard renders the SAME shared
    // PayStructureForm the campaign/finances pages do, so every field that
    // form displays has to come down here — a master priced on REPLACE /
    // COMBINED_BRACKETED with a retainer previewed as ADD / PER_VIDEO / no
    // retainer, which is a different pay deal than the one being joined.
    cpmTiers: [{ views: 100_000, ratePerUnit: 3 }],
    cpmMode: "REPLACE",
    tierEvaluationMode: "COMBINED_BRACKETED",
    viewAggregationMode: "COMBINED",
    viewFreezeDays: 30,
    retainerEnabled: true,
    retainerAmount: new Prisma.Decimal(250),
    flatRateEnabled: true,
    flatRateAmount: new Prisma.Decimal(750),
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: SESSION_USER, error: null });
  userFindUniqueMock.mockResolvedValue({
    role: "CREATOR",
    isCreatorEnabled: false,
  });
  store = {};
  wireGate();
});

describe("preview GET — happy path", () => {
  it("capable creator + joinable master → 200 with parse-ready config (id = master id, money as numbers)", async () => {
    store["master-a"] = joinableMaster();

    const res = await GET(reqFor("master-a"), params("master-a"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      id: "master-a",
      name: "Acme Open",
      description: "desc",
      color: "#111111",
      brandId: "brand-7",
      // brandId set but the mock loaded no brand.orgType → FAIL CLOSED to
      // sponsored (locked). See the explicit brandSponsored suite below.
      brandSponsored: true,
      defaultHashtags: "#brand #fixed",
      dailyVideos: 4,
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmMinViews: null,
      // Advanced CPM + Stack 2, added so the preview matches what the shared
      // form renders. retainerAmount is a Decimal on the row and MUST be
      // serialized to a plain number like paymentPerVideo/cpmRate.
      cpmTiers: [{ views: 100_000, ratePerUnit: 3 }],
      cpmMode: "REPLACE",
      tierEvaluationMode: "COMBINED_BRACKETED",
      viewAggregationMode: "COMBINED",
      viewFreezeDays: 30,
      retainerEnabled: true,
      retainerAmount: 250,
      flatRateEnabled: true,
      flatRateAmount: 750,
    });
    // ZERO writes at entry — the whole point of Resolution B.
    expect(campaignCreateMock).not.toHaveBeenCalled();
    expect(campaignUpdateMock).not.toHaveBeenCalled();
  });

  it("a STANDALONE master (brandId null, isMaster) previews with brandId null (drives CASE B)", async () => {
    store["master-b"] = joinableMaster({
      id: "master-b",
      brandId: null,
      userId: "admin-9",
    });
    const res = await GET(reqFor("master-b"), params("master-b"));
    expect(res.status).toBe(200);
    expect((await res.json()).brandId).toBeNull();
  });
});

describe("preview GET — the whole pay structure reaches the wizard (M3)", () => {
  // The join wizard's step 4 renders the SAME PayStructureForm as the campaign
  // detail and finances pages. Anything that form shows but this route does not
  // send renders as the component's DEFAULT, so the joiner previews a pay deal
  // the master does not actually offer (ADD instead of REPLACE, PER_VIDEO
  // instead of COMBINED_BRACKETED, no retainer at all).
  const FORM_FIELDS = [
    "cpmTiers",
    "cpmMode",
    "tierEvaluationMode",
    "viewAggregationMode",
    "viewFreezeDays",
    "retainerEnabled",
    "retainerAmount",
    "flatRateEnabled",
    "flatRateAmount",
  ] as const;

  it.each(FORM_FIELDS)("selects %s from the master row", async (field) => {
    store["master-a"] = joinableMaster();
    await GET(reqFor("master-a"), params("master-a"));
    const args = campaignFindFirstMock.mock.calls[0][0] as {
      select?: Record<string, unknown>;
    };
    expect(args.select?.[field]).toBe(true);
  });

  it.each(FORM_FIELDS)("returns %s in the preview body", async (field) => {
    store["master-a"] = joinableMaster();
    const body = (await (
      await GET(reqFor("master-a"), params("master-a"))
    ).json()) as Record<string, unknown>;
    expect(field in body).toBe(true);
    expect(body[field]).not.toBeUndefined();
  });

  it("serializes the retainer Decimal to a number and keeps the master's real modes", async () => {
    store["master-a"] = joinableMaster();
    const body = await (await GET(reqFor("master-a"), params("master-a"))).json();
    expect(typeof body.retainerAmount).toBe("number");
    expect(body.retainerAmount).toBe(250);
    expect(body.cpmMode).toBe("REPLACE");
    expect(body.tierEvaluationMode).toBe("COMBINED_BRACKETED");
    expect(body.viewAggregationMode).toBe("COMBINED");
    expect(body.viewFreezeDays).toBe(30);
    expect(body.retainerEnabled).toBe(true);
    expect(body.cpmTiers).toEqual([{ views: 100_000, ratePerUnit: 3 }]);
  });

  it("a master with the lanes OFF previews them off (no phantom retainer)", async () => {
    store["master-off"] = joinableMaster({
      id: "master-off",
      cpmTiers: null,
      cpmMode: "ADD",
      tierEvaluationMode: "PER_VIDEO",
      viewAggregationMode: "HIGHEST",
      viewFreezeDays: null,
      retainerEnabled: false,
      retainerAmount: null,
      flatRateEnabled: false,
      flatRateAmount: null,
    });
    const body = await (await GET(reqFor("master-off"), params("master-off"))).json();
    expect(body.retainerEnabled).toBe(false);
    expect(body.retainerAmount).toBeNull();
    expect(body.flatRateEnabled).toBe(false);
    expect(body.flatRateAmount).toBeNull();
    expect(body.viewFreezeDays).toBeNull();
    expect(body.cpmTiers).toBeNull();
  });
});

describe("preview GET — brandSponsored flag (drives the wizard's read-only lanes)", () => {
  it("a real BRAND-sponsored master (orgType BRAND) → brandSponsored true (steps 2-4 locked)", async () => {
    store["master-a"] = joinableMaster({ brand: { orgType: "BRAND" } });
    const res = await GET(reqFor("master-a"), params("master-a"));
    expect(res.status).toBe(200);
    expect((await res.json()).brandSponsored).toBe(true);
  });

  it("a COMMUNITY-org master (brandId set, orgType COMMUNITY) → brandSponsored false (joiner controls steps 2-4)", async () => {
    store["master-c"] = joinableMaster({
      id: "master-c",
      brandId: "community-org-1",
      brand: { orgType: "COMMUNITY" },
    });
    const res = await GET(reqFor("master-c"), params("master-c"));
    expect(res.status).toBe(200);
    expect((await res.json()).brandSponsored).toBe(false);
  });

  it("a STANDALONE master (brandId null) → brandSponsored false", async () => {
    store["master-b"] = joinableMaster({ id: "master-b", brandId: null, brand: null });
    const res = await GET(reqFor("master-b"), params("master-b"));
    expect(res.status).toBe(200);
    expect((await res.json()).brandSponsored).toBe(false);
  });

  it("FAIL CLOSED: a brand-linked master whose orgType did NOT load → brandSponsored true (locked)", async () => {
    // brandId set but the brand relation/ orgType is absent — the predicate can't
    // prove it's a COMMUNITY org, so it must lock rather than silently unlock.
    store["master-x"] = joinableMaster({ id: "master-x", brandId: "brand-9", brand: null });
    const res = await GET(reqFor("master-x"), params("master-x"));
    expect(res.status).toBe(200);
    expect((await res.json()).brandSponsored).toBe(true);
  });
});

describe("preview GET — non-creator", () => {
  it("a non-creator account → 403 without upgradeRequired (creator-required affordance)", async () => {
    userFindUniqueMock.mockResolvedValue({ role: "VA", isCreatorEnabled: false });
    store["master-a"] = joinableMaster();

    const res = await GET(reqFor("master-a"), params("master-a"));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.upgradeRequired).toBeUndefined();
    expect(body.error).toMatch(/creator accounts/i);
    // Gate short-circuits before touching the campaign row.
    expect(campaignFindFirstMock).not.toHaveBeenCalled();
  });
});

describe("preview GET — (e) foreign/hidden/nonexistent → identical 404", () => {
  it("nonexistent id, a hidden (isJoinable false) master, and a replica all 404 with the SAME body", async () => {
    // hidden: exists but isJoinable false → gated out.
    store["hidden"] = joinableMaster({ id: "hidden", isJoinable: false });
    // replica: masterCampaignId set → not a real master (gate + strict check).
    store["replica"] = joinableMaster({
      id: "replica",
      isMaster: false,
      brandId: null,
      masterCampaignId: "some-master",
    });

    const nonexistent = await GET(reqFor("ghost"), params("ghost"));
    const hidden = await GET(reqFor("hidden"), params("hidden"));
    const replica = await GET(reqFor("replica"), params("replica"));

    expect(nonexistent.status).toBe(404);
    expect(hidden.status).toBe(404);
    expect(replica.status).toBe(404);

    const b1 = await nonexistent.json();
    const b2 = await hidden.json();
    const b3 = await replica.json();
    expect(b1).toEqual(b2);
    expect(b2).toEqual(b3);
    expect(b1).toEqual({ error: "This campaign is not open for joining." });
  });

  it("a STANDALONE master the caller OWNS → 200 with the config (self-join is ALLOWED for standalone; the wizard opens on the owner's own master; owner 2026-07-17)", async () => {
    // brandId null → standalone. The narrowed OWN_CAMPAIGN guard (R2 #1) only
    // rejects a BRANDED owned master, so a standalone one still previews.
    store["mine"] = joinableMaster({
      id: "mine",
      userId: SESSION_USER,
      brandId: null,
    });
    const res = await GET(reqFor("mine"), params("mine"));
    expect(res.status).toBe(200);
    const body = await res.json();
    // The preview returns the master's public config, same as for any creator.
    expect(body.id).toBe("mine");
    expect(body.name).toBe("Acme Open");
    expect(body.brandId).toBeNull();
    // Still read-only at entry — no write even for the owner.
    expect(campaignCreateMock).not.toHaveBeenCalled();
    expect(campaignUpdateMock).not.toHaveBeenCalled();
  });

  it("a BRANDED master the caller OWNS → 404 (self-join REJECTED for branded; R2 #1 — its replica would be an unusable org-root-shaped campaign; owner 2026-07-17)", async () => {
    // brandId non-null + userId === the session user → the narrowed OWN_CAMPAIGN
    // rejection fires so the wizard never opens for the branded self-join.
    store["mine-branded"] = joinableMaster({
      id: "mine-branded",
      userId: SESSION_USER,
      brandId: "brand-7",
    });
    const res = await GET(reqFor("mine-branded"), params("mine-branded"));
    expect(res.status).toBe(404);
    const body = await res.json();
    // Branded-accurate copy — explains the brand already owns it (NOT the old
    // "use a different creator account" standalone copy).
    expect(body.error).toMatch(/your brand/i);
    // Still zero writes.
    expect(campaignCreateMock).not.toHaveBeenCalled();
    expect(campaignUpdateMock).not.toHaveBeenCalled();
  });

  it("an org-root branded master the caller OWNS (userId === brandId === caller) → 404 (the concrete Codex R2 #1 break)", async () => {
    // The exact reachable break: a creator-enabled BRAND owner (userId === brandId
    // === session user) self-joining its own org-root branded master.
    store["org-root"] = joinableMaster({
      id: "org-root",
      userId: SESSION_USER,
      brandId: SESSION_USER,
    });
    const res = await GET(reqFor("org-root"), params("org-root"));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/your brand/i);
    expect(campaignCreateMock).not.toHaveBeenCalled();
  });
});
