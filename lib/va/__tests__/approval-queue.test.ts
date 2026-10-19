/**
 * getVaApprovalQueue — the /va/approvals read model (Ultra Inc 4, plan §3).
 *
 * NEW PREDICATE (owner product model): the Ultra tier is Ripple's own creator
 * offer, unrelated to brands — the VA approves EVERY held cut of their assigned
 * creators, brand-sponsored or not. The queue is scoped by ROSTER
 * (`userId ∈ creatorIds`) + footage readiness (PENDING_APPROVAL, creativePhase
 * FEEDBACK, editorState DONE), and NO LONGER by the campaign's brand shape.
 *
 * This suite exists to FAIL if the retired brand-sponsored campaign filter
 * (`campaign: { brandId != null, brand.orgType != COMMUNITY }`) is ever
 * reintroduced: the fake prisma boundary evaluates a `campaign` WHERE clause if
 * the code emits one, so restoring the old filter would drop the non-brand and
 * community rows and turn the "non-brand post APPEARS" cases RED (mutation
 * anchor). It also pins the FIX 1 footage-readiness gate (a mid-revision cut
 * must never be approvable) and the IDOR short-circuit.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const COMMUNITY = "COMMUNITY";

interface Row {
  readonly id: string;
  readonly userId: string;
  readonly status: string;
  readonly creativePhase: string;
  readonly editorState: string;
  readonly description: string | null;
  readonly scheduledAt: Date;
  readonly createdAt: Date;
  readonly vaSentToBrandAt: Date | null;
  readonly vaDecidedAt: Date | null;
  readonly user: { readonly id: string; readonly name: string | null };
  readonly campaign: {
    readonly id: string;
    readonly name: string;
    readonly brandContactNote: string | null;
    readonly brandId: string | null;
    readonly brand: { readonly name: string; readonly orgType: string } | null;
  } | null;
  readonly video: {
    readonly id: string;
    readonly filename: string | null;
    readonly storagePath: string | null;
  } | null;
  readonly targets: readonly {
    readonly connectedAccount: {
      readonly platform: string;
      readonly username: string | null;
    } | null;
  }[];
}

/** The subset of the prisma WHERE our fake findMany actually evaluates. */
interface QueueWhere {
  readonly status?: string;
  readonly creativePhase?: string;
  readonly editorState?: string;
  readonly userId?: { readonly in?: readonly string[] };
  // Present ONLY if the retired brand filter is reintroduced (mutation anchor).
  readonly campaign?: {
    readonly brandId?: { readonly not?: null };
    readonly brand?: { readonly orgType?: { readonly not?: string } };
  };
}

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: "p-ready",
    userId: "cA",
    status: "PENDING_APPROVAL",
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    description: "cut",
    scheduledAt: new Date("2026-07-10T15:00:00.000Z"),
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    vaSentToBrandAt: null,
    vaDecidedAt: null,
    user: { id: "cA", name: "Casey", ...ENTITLED_MANAGED_CREATOR },
    campaign: {
      id: "c1",
      name: "Nike",
      brandContactNote: null,
      brandId: "brand-1",
      brand: { name: "Nike", orgType: "AGENCY" },
    },
    video: { id: "v1", filename: "a.mp4", storagePath: null },
    targets: [],
    ...overrides,
  };
}

/** A creator's OWN campaign — no brand at all (brandId null). */
const OWN_CAMPAIGN = {
  id: "c-own",
  name: "My personal series",
  brandContactNote: null,
  brandId: null,
  brand: null,
} as const;

/** A community-program campaign — has a brand row but orgType COMMUNITY. */
const COMMUNITY_CAMPAIGN = {
  id: "c-comm",
  name: "Community drop",
  brandContactNote: null,
  brandId: "brand-comm",
  brand: { name: "Some Community", orgType: COMMUNITY },
} as const;

// Assigned creator cA: a brand-ready BRAND post, a brand-ready OWN (non-brand)
// post, and a brand-ready COMMUNITY post — all three now belong in the queue.
// Plus two NOT-ready cuts (footage gate) and one UNASSIGNED creator's post.
const DATASET: readonly Row[] = [
  row({ id: "p-brand", campaign: row().campaign }),
  row({ id: "p-own", campaign: OWN_CAMPAIGN }),
  row({ id: "p-community", campaign: COMMUNITY_CAMPAIGN }),
  row({ id: "p-editing", creativePhase: "EDITING", editorState: "NOT_STARTED" }),
  row({ id: "p-midedit", creativePhase: "FEEDBACK", editorState: "IN_PROGRESS" }),
  // Another VA's creator (cZ) — a perfectly brand-ready held post that must NEVER
  // surface for cA's roster even though it is on the ULTRA pipeline.
  row({ id: "p-other-va", userId: "cZ", campaign: OWN_CAMPAIGN }),
];

function matches(where: QueueWhere, r: Row): boolean {
  if (where.status !== undefined && r.status !== where.status) return false;
  if (where.creativePhase !== undefined && r.creativePhase !== where.creativePhase) return false;
  if (where.editorState !== undefined && r.editorState !== where.editorState) return false;
  if (where.userId?.in && !where.userId.in.includes(r.userId)) return false;
  // The RETIRED brand filter. Only evaluated if the code re-emits it (mutation
  // anchor) — production no longer sends a `campaign` clause, so all brand
  // shapes pass.
  if (where.campaign) {
    if (where.campaign.brandId?.not === null && r.campaign?.brandId == null) return false;
    const notOrg = where.campaign.brand?.orgType?.not;
    if (notOrg !== undefined && (r.campaign?.brand?.orgType ?? null) === notOrg) return false;
  }
  return true;
}

const mockPrisma = vi.hoisted(() => ({ scheduledPost: { findMany: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockSignedUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: mockSignedUrl }));

import { getVaApprovalQueue } from "../approval-queue";

import {
  ENTITLED_MANAGED_CREATOR,
  FREE_PLAN_FIELDS,
  lapsedManagedCreator,
} from "@/lib/va/__tests__/fixtures/managed-fulfilment";
beforeEach(() => {
  vi.clearAllMocks();
  mockSignedUrl.mockResolvedValue("https://signed.example/x");
  mockPrisma.scheduledPost.findMany.mockImplementation(
    async (args: { where: QueueWhere }): Promise<Row[]> =>
      DATASET.filter((r) => matches(args.where, r)),
  );
});

describe("getVaApprovalQueue — roster predicate (brand coupling retired)", () => {
  it("lists an assigned ULTRA creator's NON-brand (own campaign) held post — mutation anchor", async () => {
    // MUTATION PROOF: restoring the old brand filter drops p-own → this fails.
    const ids = (await getVaApprovalQueue(["cA"])).map((r) => r.id);
    expect(ids).toContain("p-own");
  });

  it("still lists the assigned creator's brand-sponsored held post (regression)", async () => {
    const ids = (await getVaApprovalQueue(["cA"])).map((r) => r.id);
    expect(ids).toContain("p-brand");
  });

  it("lists an assigned creator's COMMUNITY-program held post (brand filter would have dropped it)", async () => {
    const ids = (await getVaApprovalQueue(["cA"])).map((r) => r.id);
    expect(ids).toContain("p-community");
  });

  it("stamps isBrandSponsored per row: true for a real brand, false for own + community", async () => {
    const rows = await getVaApprovalQueue(["cA"]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get("p-brand")?.isBrandSponsored).toBe(true);
    expect(byId.get("p-own")?.isBrandSponsored).toBe(false);
    expect(byId.get("p-community")?.isBrandSponsored).toBe(false);
  });

  // ⚠️ INVERTED TWICE, NEVER DELETED. Original: "drops a LAPSED-TRIAL creator's
  // posts — entitlement expired, roster row intact". 2026-08-15 flipped it to
  // "keeps"; 2026-08-31 the owner overrode that ruling himself — *"When I said
  // there was no clock, I didn't think about the system enough back then.
  // Override that and implement the seven-day trial thing again"* — so the
  // original is live. This is staff WORK being queued: a lapsed creator's posts
  // reaching a human VA is unpaid labour, so the strict answer is the right one.
  it("drops a LAPSED-TRIAL creator's posts — entitlement expired, roster row intact", async () => {
    const lapsedDataset: Row[] = [
      row({ id: "p-entitled", userId: "cA" }),
      row({
        id: "p-lapsed",
        userId: "cA",
        user: { id: "cA", name: "Casey", ...lapsedManagedCreator() },
      }),
    ];
    mockPrisma.scheduledPost.findMany.mockImplementation(
      async (args: { where: QueueWhere }): Promise<Row[]> =>
        lapsedDataset.filter((r) => matches(args.where, r)),
    );

    const ids = (await getVaApprovalQueue(["cA"])).map((r) => r.id);
    expect(ids.sort()).toEqual(["p-entitled"]);
  });

  it("drops a GENUINELY FINISHED trial (decided, stored FREE) creator's posts — roster row intact", async () => {
    // The shape that actually drops a creator from the queue now: not a past
    // date, but a real decision — `plan: "FREE", trialDecisionMade: true`.
    const finishedDataset: Row[] = [
      row({ id: "p-entitled", userId: "cA" }),
      row({
        id: "p-finished",
        userId: "cA",
        user: {
          id: "cA",
          name: "Casey",
          ...{ managedByVa: { id: "va-assignment-1" }, ...FREE_PLAN_FIELDS },
        },
      }),
    ];
    mockPrisma.scheduledPost.findMany.mockImplementation(
      async (args: { where: QueueWhere }): Promise<Row[]> =>
        finishedDataset.filter((r) => matches(args.where, r)),
    );

    const ids = (await getVaApprovalQueue(["cA"])).map((r) => r.id);
    expect(ids).toEqual(["p-entitled"]);
    // The gate SUSPENDS fulfilment — the module has no delete capability at all,
    // so the assignment row cannot be torn down here.
    expect("vaAssignment" in mockPrisma).toBe(false);
  });

  it("drops NOT-ready cuts — EDITING and mid-edit never appear (FIX 1 footage gate)", async () => {
    const ids = (await getVaApprovalQueue(["cA"])).map((r) => r.id);
    expect(ids).not.toContain("p-editing");
    expect(ids).not.toContain("p-midedit");
  });

  it("cross-tenant: another VA's creator (cZ) never surfaces for cA's roster, even on ULTRA", async () => {
    const ids = (await getVaApprovalQueue(["cA"])).map((r) => r.id);
    expect(ids).not.toContain("p-other-va");
    // And scoping is symmetric — cZ's roster sees only cZ's post.
    const zIds = (await getVaApprovalQueue(["cZ"])).map((r) => r.id);
    expect(zIds).toEqual(["p-other-va"]);
  });

  it("pins status + creativePhase + editorState + roster userId in the query (no brand clause)", async () => {
    await getVaApprovalQueue(["cA"]);
    const call = mockPrisma.scheduledPost.findMany.mock.calls.at(-1)![0] as {
      where: QueueWhere;
    };
    expect(call.where).toMatchObject({
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      userId: { in: ["cA"] },
    });
    // The retired brand filter must NOT be emitted.
    expect(call.where.campaign).toBeUndefined();
  });

  it("M2: carries the billed Facebook crosspost count for the approve price", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValueOnce([row({
      campaign: { ...row().campaign!, boostedFacebookCrosspost: true } as Row["campaign"],
      targets: [{ igFacebookCrosspost: null, connectedAccount: { platform: "INSTAGRAM", username: "a", provider: "PARTNER", swelloAccountMapping: { facebookLinked: true } } }] as unknown as Row["targets"],
    })]);
    const [only] = await getVaApprovalQueue(["cA"]);
    expect(only.facebookCrosspostUnits).toBe(1);
    expect(only.platforms).toEqual([{ platform: "INSTAGRAM", username: "a" }]);
  });

  it("empty assignment scope → [] with NO DB read (IDOR short-circuit preserved)", async () => {
    const rows = await getVaApprovalQueue([]);
    expect(rows).toEqual([]);
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
});
