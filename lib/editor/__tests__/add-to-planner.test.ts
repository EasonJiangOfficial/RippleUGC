/**
 * Q12.6 — "Add to Post Planner" on a DELIVERED edit request.
 *
 * Three properties, and each needs the fake to be honest in a specific way:
 *
 *   1. IT GOES THROUGH `lib/scheduling/create.ts`. Asserted by spying on the
 *      SHARED LAYER module itself, not on Prisma: a hand-rolled
 *      `prisma.scheduledPost.create` would still produce a row and still pass a
 *      row-count assertion, which is exactly how a codebase accumulates 14
 *      un-migrated call sites. The spy wraps the real implementation, so the
 *      row is still genuinely created and every other assertion stays real.
 *
 *   2. IT CARRIES campaign + reference video + caption. Asserted by reading the
 *      created row's FIELDS, not by trusting the call happened.
 *
 *   3. IT IS IDEMPOTENT UNDER A DOUBLE-CLICK. This is the one that a naive fake
 *      makes untestable. `pg_advisory_xact_lock` is therefore modelled as a
 *      REAL per-key async mutex (the precedent is
 *      lib/ultra/__tests__/slot-serialization.adversarial.test.ts) and
 *      `Video.storagePath`'s `@unique` is modelled as a REAL constraint that
 *      throws P2002. Without both, two concurrent Adds would interleave freely
 *      and the test would pass whether or not the lock existed.
 *
 * NON-VACUITY: verified by deleting the advisory lock (concurrent case goes
 * red), deleting the existing-row lookup (sequential case goes red), and
 * replacing `createScheduledPostRow` with a direct create (property 1 goes
 * red). Red counts are in the unit report.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

// ── The shared scheduling layer, SPIED but REAL ─────────────────────────────
const createRowSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scheduling/create", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/create")>();
  return {
    ...actual,
    createScheduledPostRow: (...args: Parameters<typeof actual.createScheduledPostRow>) => {
      createRowSpy(...args);
      return actual.createScheduledPostRow(...args);
    },
  };
});

// ═══════════════════════════════════════════════════════════════════════════
// A fake that models the two constraints this feature's idempotency rests on
// ═══════════════════════════════════════════════════════════════════════════

interface Row {
  [k: string]: unknown;
}

const editRequests = new Map<string, Row>();
const campaignRows = new Map<string, Row>();
const videoRows = new Map<string, Row>();
const postRows = new Map<string, Row>();
/** Every key ever locked, in order — so a test can assert the lock was taken. */
const lockLog: string[] = [];

/**
 * `pg_advisory_xact_lock` modelled as a REAL per-key async mutex.
 *
 * A fake that merely RECORDED the lock call would let two concurrent
 * transactions interleave freely, and the double-click test would then pass
 * whether or not the production code took a lock at all — the definition of a
 * vacuous test. Each acquirer chains behind the previous holder and only
 * proceeds once that holder's transaction has released.
 */
const lockChain = new Map<string, Promise<void>>();

async function acquireLock(key: string): Promise<() => void> {
  let release!: () => void;
  const mine = new Promise<void>((r) => {
    release = r;
  });
  const previous = lockChain.get(key) ?? Promise.resolve();
  lockChain.set(
    key,
    previous.then(() => mine),
  );
  await previous;
  return release;
}

let ids = 0;
const nextId = (p: string) => `${p}_${++ids}`;

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === "object" && "in" in (v as object)) {
      return (v as { in: unknown[] }).in.includes(row[k]);
    }
    return row[k] === v;
  });
}

function uniqueViolation(target: string) {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
    meta: { target: [target] },
  });
}

function makeClient(releases: Array<() => void> | null) {
  return {
    editRequest: {
      async findFirst({ where }: { where: Row }) {
        for (const r of editRequests.values()) {
          if (matches(r, where)) return { ...r };
        }
        return null;
      },
    },
    campaign: {
      async findMany({ where }: { where: Row }) {
        return [...campaignRows.values()]
          .filter((c) => matches(c, where))
          .map((c) => ({ ...c }));
      },
    },
    video: {
      async findUnique({ where }: { where: Row }) {
        for (const v of videoRows.values()) {
          if (matches(v, where)) return { ...v };
        }
        return null;
      },
      async create({ data }: { data: Row }) {
        // `Video.storagePath` is @unique — REAL, so a lost race throws rather
        // than quietly minting a second Video for one delivered object.
        for (const v of videoRows.values()) {
          if (v.storagePath === data.storagePath) throw uniqueViolation("storagePath");
        }
        const row = { id: nextId("vid"), ...data };
        videoRows.set(row.id as string, row);
        return { ...row };
      },
    },
    scheduledPost: {
      async findFirst({ where }: { where: Row }) {
        for (const p of postRows.values()) {
          if (matches(p, where)) return { ...p };
        }
        return null;
      },
      async create({ data }: { data: Row }) {
        const row = { id: nextId("post"), createdAt: new Date(), ...data };
        postRows.set(row.id as string, row);
        return { ...row };
      },
    },
    async $executeRaw(sql: unknown) {
      // Production calls `tx.$executeRaw(Prisma.sql`…(${key}, 0)`)` — ONE
      // argument, a `Sql` object whose `.values` holds the interpolations.
      const values = (sql as { values?: unknown[] })?.values ?? [];
      const key = values[0];
      if (typeof key !== "string") return 0;
      lockLog.push(key);
      const release = await acquireLock(key);
      releases?.push(release);
      return 1;
    },
  };
}

const prismaFake = {
  ...makeClient(null),
  async $transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    // The lock is xact-scoped, so every lock this transaction took is released
    // when it ends — on commit OR on rollback. There is no unlock path to forget.
    const held: Array<() => void> = [];
    const tx = makeClient(held);
    try {
      return await fn(tx);
    } finally {
      for (const release of held) release();
    }
  },
};

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return prismaFake;
  },
}));

import { addDeliveredEditToPlanner } from "@/lib/editor/creator-requests";

const CREATOR = "u_creator";
const CAMPAIGN = "camp_1";
const REQUEST = "req_1";
const DELIVERED_PATH = "editor-deliveries/u_editor/final-cut.mp4";

function seedDelivered(overrides: Row = {}) {
  editRequests.set(REQUEST, {
    id: REQUEST,
    creatorUserId: CREATOR,
    status: "DELIVERED",
    title: "Gym bag essentials",
    caption: "3 things I never train without",
    notes: "Punchy cuts, captions on every line.",
    referenceVideoId: "ref_abc",
    referenceVideoType: "TREND_VIDEO",
    referenceVideoSnapshot: { title: "The original" },
    deliveredAssetPath: DELIVERED_PATH,
    deliveryNote: "Two versions in the folder.",
    ...overrides,
  });
}

function seedCampaign(overrides: Row = {}) {
  campaignRows.set(CAMPAIGN, {
    id: CAMPAIGN,
    name: "Summer cuts",
    color: "#22c55e",
    brandId: null,
    userId: CREATOR,
    isMaster: false,
    archivedAt: null,
    brand: null,
    ...overrides,
  });
}

beforeEach(() => {
  editRequests.clear();
  campaignRows.clear();
  videoRows.clear();
  postRows.clear();
  lockLog.length = 0;
  lockChain.clear();
  ids = 0;
  vi.clearAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q12.6 — Add creates ONE planner row, through the shared layer", () => {
  it("routes through lib/scheduling/create.ts as the SEVENTH origin", async () => {
    seedDelivered();
    seedCampaign();

    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });

    expect(res).toMatchObject({ ok: true, created: true });
    // The SEAM, not just the row: a hand-rolled create would leave this at 0.
    expect(createRowSpy).toHaveBeenCalledTimes(1);
    expect(createRowSpy.mock.calls[0]![0]).toMatchObject({
      origin: "EDIT_REQUEST_DELIVERY",
      userId: CREATOR,
      campaignId: CAMPAIGN,
      hasVideo: true,
      // No targets and no publish job — this row still has to be scheduled,
      // and THAT is what costs the separate 1 POST credit.
      hasTargets: false,
      willPublish: false,
    });
  });

  it("carries campaign + reference video + caption + notes onto the row", async () => {
    seedDelivered();
    seedCampaign();

    await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });

    const post = [...postRows.values()][0]!;
    expect(post).toMatchObject({
      userId: CREATOR,
      campaignId: CAMPAIGN,
      // "the caption, and everything"
      description: "3 things I never train without",
      script: "Punchy cuts, captions on every line.",
      // "the reference video"
      referenceVideoId: "ref_abc",
      referenceVideoType: "TREND_VIDEO",
      referenceVideoSnapshot: { title: "The original" },
      status: "SCHEDULED",
    });
    // The delivered object became a first-class Video, attached to the row.
    const video = [...videoRows.values()][0]!;
    expect(video.storagePath).toBe(DELIVERED_PATH);
    expect(post.videoId).toBe(video.id);
    // NOT publishable until scheduled for real.
    expect(post.publishJobId).toBeUndefined();
  });

  it("takes the advisory lock keyed on THIS request", async () => {
    seedDelivered();
    seedCampaign();
    await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(lockLog).toEqual([`edit-request-add-to-planner:${REQUEST}`]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q12.6 — Add is IDEMPOTENT", () => {
  it("a SEQUENTIAL second Add returns the first row and creates nothing", async () => {
    seedDelivered();
    seedCampaign();

    const first = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    const second = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });

    expect(first).toMatchObject({ ok: true, created: true });
    expect(second).toMatchObject({ ok: true, created: false });
    if (!first.ok || !second.ok) throw new Error("unreachable");
    expect(second.scheduledPostId).toBe(first.scheduledPostId);

    // The authority: exactly ONE planner row and ONE video, in the store.
    expect(postRows.size).toBe(1);
    expect(videoRows.size).toBe(1);
    // And the shared layer was entered exactly once — a replay is not a create.
    expect(createRowSpy).toHaveBeenCalledTimes(1);
  });

  it("a CONCURRENT double-click creates exactly ONE row", async () => {
    // The real double-click: two in-flight requests, neither having seen the
    // other's write. Without the advisory lock both would read "no row yet".
    seedDelivered();
    seedCampaign();

    const [a, b] = await Promise.all([
      addDeliveredEditToPlanner({
        creatorUserId: CREATOR,
        editRequestId: REQUEST,
        campaignId: CAMPAIGN,
      }),
      addDeliveredEditToPlanner({
        creatorUserId: CREATOR,
        editRequestId: REQUEST,
        campaignId: CAMPAIGN,
      }),
    ]);

    expect(postRows.size).toBe(1);
    expect(videoRows.size).toBe(1);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) throw new Error("unreachable");
    expect(a.scheduledPostId).toBe(b.scheduledPostId);
    // Exactly one of them did the creating.
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    expect(createRowSpy).toHaveBeenCalledTimes(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q12.6 — the campaign is REQUIRED and must be postable", () => {
  it("refuses a blank campaign before reading anything", async () => {
    seedDelivered();
    seedCampaign();
    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: "   ",
    });
    expect(res).toMatchObject({ ok: false, status: 400, reason: "CAMPAIGN_REQUIRED" });
    expect(postRows.size).toBe(0);
  });

  it("refuses a campaign this creator does not own", async () => {
    seedDelivered();
    seedCampaign({ userId: "u_someone_else" });
    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(res).toMatchObject({ ok: false, status: 404, reason: "CAMPAIGN_NOT_FOUND" });
    expect(postRows.size).toBe(0);
  });

  it("refuses an ARCHIVED campaign", async () => {
    seedDelivered();
    seedCampaign({ archivedAt: new Date() });
    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(res).toMatchObject({ ok: false, reason: "CAMPAIGN_NOT_FOUND" });
  });

  it("refuses a COMMUNITY campaign — the planner's own postable rule", async () => {
    // `excludeCommunityCampaigns` is the literal function the planner's picker
    // calls. A community is a metrics-only program and is not postable, so it
    // must not be addable here either.
    seedDelivered();
    seedCampaign({
      brandId: "org_community",
      brand: { id: "org_community", orgType: "COMMUNITY" },
    });
    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(res).toMatchObject({ ok: false, reason: "CAMPAIGN_NOT_FOUND" });
    expect(postRows.size).toBe(0);
  });

  it("ACCEPTS a partnered-brand campaign (the positive control)", async () => {
    seedDelivered();
    seedCampaign({
      brandId: "org_brand",
      brand: { id: "org_brand", orgType: "BRAND" },
    });
    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(res).toMatchObject({ ok: true, created: true });
  });

  it("refuses an ORG-ROOT brand campaign (dual-account F1)", async () => {
    // userId === brandId is the org's OWN program row. A creator post minted
    // into it produces a pay-cycle entry where the org pays its own owner.
    seedDelivered();
    seedCampaign({ brandId: CREATOR, brand: { id: CREATOR, orgType: "BRAND" } });
    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(res).toMatchObject({ ok: false, reason: "CAMPAIGN_NOT_FOUND" });
    expect(postRows.size).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Q12.6 — only a DELIVERED request of YOUR OWN is addable", () => {
  it("refuses another creator's request as NOT FOUND", async () => {
    seedDelivered({ creatorUserId: "u_someone_else" });
    seedCampaign();
    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(res).toMatchObject({ ok: false, status: 404, reason: "REQUEST_NOT_FOUND" });
    expect(postRows.size).toBe(0);
  });

  for (const status of ["AVAILABLE", "CLAIMED", "CANCELLED"]) {
    it(`refuses a ${status} request`, async () => {
      seedDelivered({ status });
      seedCampaign();
      const res = await addDeliveredEditToPlanner({
        creatorUserId: CREATOR,
        editRequestId: REQUEST,
        campaignId: CAMPAIGN,
      });
      expect(res).toMatchObject({ ok: false, status: 409, reason: "NOT_DELIVERED" });
      expect(postRows.size).toBe(0);
    });
  }

  it("refuses a DELIVERED request with no attached asset", async () => {
    seedDelivered({ deliveredAssetPath: null });
    seedCampaign();
    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(res).toMatchObject({ ok: false, reason: "NO_DELIVERED_ASSET" });
  });
});
