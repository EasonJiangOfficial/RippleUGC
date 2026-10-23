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
/** Backs `canCreatePost` (`prisma.user.findUnique` + trial window start). */
const userRows = new Map<string, Row>();
/** Backs the accounts-gate (lib/posts/require-linked-account-campaign.ts). */
const connectedAccountRows = new Map<string, Row>();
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
    // The creator's IANA zone, when we have ever been told one. There is no
    // `User.timezone` column, so the Drive folder row is the only place the
    // app has asked — `creatorTimeZone` reads it so the planner's default 9:00
    // slot lands in the CREATOR's morning rather than the server's. No folder
    // here ⇒ null ⇒ the UTC fallback, which is what these cases assert against.
    driveWatchFolder: {
      async findFirst() {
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
    user: {
      async findUnique({ where, select }: { where: Row; select?: Row }) {
        const row = userRows.get(where.id as string);
        if (!row) return null;
        if (!select) return { ...row };
        const picked: Row = {};
        for (const k of Object.keys(select)) {
          if (select[k]) picked[k] = row[k];
        }
        return picked;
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
    connectedAccount: {
      // Only what lib/posts/require-linked-account-campaign.ts's query
      // needs: userId + disconnectedAt: null + campaignId: not null +
      // the referenced campaign not archived. Hand-rolled rather than
      // routed through `matches()` — the real query nests a relation
      // filter (`campaign: { archivedAt: null }`) that helper does not
      // model.
      async count({ where }: { where: Row }) {
        let n = 0;
        for (const a of connectedAccountRows.values()) {
          if (a.userId !== where.userId) continue;
          if (a.disconnectedAt !== null) continue;
          if (!a.campaignId) continue;
          const campaign = campaignRows.get(a.campaignId as string);
          if (!campaign || campaign.archivedAt !== null) continue;
          n += 1;
        }
        return n;
      },
    },
    scheduledPost: {
      async findFirst({ where }: { where: Row }) {
        for (const p of postRows.values()) {
          if (matches(p, where)) return { ...p };
        }
        return null;
      },
      async count({ where }: { where: Row }) {
        return [...postRows.values()].filter((p) => matches(p, where)).length;
      },
      async create({ data }: { data: Row }) {
        const row = { id: nextId("post"), createdAt: new Date(), ...data };
        postRows.set(row.id as string, row);
        return { ...row };
      },
      // Only the shape the composer-raised-request ATTACH branch needs:
      // a CAS on (id, userId, videoId: null).
      async updateMany({ where, data }: { where: Row; data: Row }) {
        const row = postRows.get(where.id as string);
        if (!row || !matches(row, where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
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
// `@/lib/plan` (canCreatePost) reaches for Stripe at module load.
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));
// The mint now records the delivered object's REAL type and size instead of a
// `video/mp4` / 0-byte placeholder, so it HEADs the object. No bucket here —
// the null stands for "storage could not be read", the degraded path.
vi.mock("@/lib/storage", () => ({ headObject: async () => null }));

import { addDeliveredEditToPlanner } from "@/lib/editor/creator-requests";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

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
    videoCount: 1,
    deliveries: [],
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

/**
 * ⛳ THE ACCOUNTS GATE (owner, 2026-08-14) — see
 * lib/posts/require-linked-account-campaign.ts. Seeded by default in
 * `beforeEach` (satisfied) so this suite, which is about the Add-to-planner
 * feature's OWN rules, is unaffected; the dedicated describe block below
 * clears it to test the gate itself.
 */
function seedLinkedAccount(campaignId: string = CAMPAIGN, overrides: Row = {}) {
  const id = nextId("acct");
  connectedAccountRows.set(id, {
    id,
    userId: CREATOR,
    campaignId,
    disconnectedAt: null,
    ...overrides,
  });
}

function seedPayingUser() {
  // Default: a committed subscriber. `canCreatePost` then skips the trial
  // budget entirely, so this suite's own rules stay the subject.
  userRows.set(CREATOR, {
    id: CREATOR,
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_live",
    trialDecisionMade: true,
    creatorTrialGrantedAt: null,
  });
}

/**
 * ⚠️ THE TRIAL IS SEEDED **LIVE** (fixed 2026-08-31). It used to be
 * `now - 6 days`, i.e. an already-lapsed trial — harmless while a date ended
 * nothing, and fatal to these cases once the owner brought the seven-day clock
 * back (*"When I said there was no clock, I didn't think about the system
 * enough back then. Override that and implement the seven-day trial thing
 * again"*). With a lapsed date every case in the Q12.6 block would 403 on the
 * CLOCK, including the ANTI-VACUITY one whose whole job is to prove the 5th
 * mint still succeeds. The block tests the POST CAP, so the clock must be live.
 */
function seedTrialUser() {
  userRows.set(CREATOR, {
    id: CREATOR,
    plan: "MAX",
    trialEndsAt: new Date(Date.now() + 6 * 86_400_000),
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    creatorTrialGrantedAt: null,
  });
}

function seedPublishedPosts(n: number) {
  for (let i = 0; i < n; i++) {
    const id = nextId("posted");
    postRows.set(id, {
      id,
      userId: CREATOR,
      status: "PUBLISHED",
      videoId: `vid_old_${i}`,
      createdAt: new Date(),
    });
  }
}

beforeEach(() => {
  editRequests.clear();
  campaignRows.clear();
  videoRows.clear();
  postRows.clear();
  userRows.clear();
  connectedAccountRows.clear();
  lockLog.length = 0;
  lockChain.clear();
  ids = 0;
  vi.clearAllMocks();
  seedLinkedAccount();
  seedPayingUser();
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

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ THE ACCOUNTS GATE — a newly-discovered creation path (Codex review,
// 2026-08-14 Part A enumeration). This is the SEVENTH way a ScheduledPost
// row can come into existence, found by rebuilding the createScheduledPostRow
// caller list from the code rather than trusting the original six-route
// list. It must refuse a genuinely NEW row exactly like every other
// creation path, and it must NEVER refuse a replay — the two branches above
// (an existing video match, or a composer-raised request's own row) are
// COMPLETING existing work, not creating it.
// ═══════════════════════════════════════════════════════════════════════════
describe("Q12.6 — the accounts gate (owner, 2026-08-14)", () => {
  it("refuses to mint a genuinely NEW row when the creator has no linked-account campaign", async () => {
    seedDelivered();
    seedCampaign();
    connectedAccountRows.clear();

    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });

    expect(res).toMatchObject({ ok: false, status: 403, reason: "NO_LINKED_ACCOUNT_CAMPAIGN" });
    expect(postRows.size).toBe(0);
    expect(createRowSpy).not.toHaveBeenCalled();
  });

  it("allows it once a campaign has a linked account", async () => {
    seedDelivered();
    seedCampaign();
    // beforeEach already seeded one — the positive control, explicit.
    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(res).toMatchObject({ ok: true, created: true });
  });

  it("does NOT block a REPLAY (existing video match) even with zero linked accounts", async () => {
    seedDelivered();
    seedCampaign();
    const first = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(first).toMatchObject({ ok: true, created: true });

    // Every account disconnects between the two calls.
    connectedAccountRows.clear();

    const second = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(second).toMatchObject({ ok: true, created: false });
    if (!first.ok || !second.ok) throw new Error("unreachable");
    expect(second.scheduledPostId).toBe(first.scheduledPostId);
    expect(postRows.size).toBe(1);
  });

  it("does NOT block ATTACHING to a composer-raised request's own existing row, even with zero linked accounts", async () => {
    // A Plan-path composer request already has a planner row — see the
    // function's own docblock ("A COMPOSER-RAISED REQUEST ALREADY HAS A
    // PLANNER ROW"). Model that: the row pre-exists (created earlier, while
    // linked) and the request points at it.
    seedCampaign();
    const preExistingPostId = nextId("post");
    postRows.set(preExistingPostId, {
      id: preExistingPostId,
      userId: CREATOR,
      campaignId: CAMPAIGN,
      videoId: null,
    });
    seedDelivered({ scheduledPostId: preExistingPostId });

    // Every account is disconnected BEFORE the Add — this is completing a
    // row that already existed, not creating one.
    connectedAccountRows.clear();

    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });

    expect(res).toMatchObject({ ok: true, created: false, scheduledPostId: preExistingPostId });
    expect(createRowSpy).not.toHaveBeenCalled();
    expect(postRows.size).toBe(1);
  });

  it("returns output two to the second original planner row without minting another", async () => {
    seedCampaign();
    postRows.set("planned-0", { id: "planned-0", userId: CREATOR, campaignId: CAMPAIGN, videoId: null });
    postRows.set("planned-1", { id: "planned-1", userId: CREATOR, campaignId: CAMPAIGN, videoId: null });
    seedDelivered({
      videoCount: 2,
      plannedPostIds: ["planned-0", "planned-1"],
      scheduledPostId: "planned-0",
      deliveries: [
        { index: 0, assetPath: DELIVERED_PATH },
        { index: 1, assetPath: "edit-deliveries/req_1/second.mp4" },
      ],
    });
    connectedAccountRows.clear();
    const result = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR, editRequestId: REQUEST, campaignId: CAMPAIGN, deliveryIndex: 1,
    });
    expect(result).toMatchObject({ ok: true, created: false, scheduledPostId: "planned-1" });
    expect(postRows.size).toBe(2);
    expect(createRowSpy).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE TRIAL GATE — this origin never called `canCreatePost`.
// `assertSchedulingAllowed` is inert (worker boundary), and TrialGate only
// walls pages, so a delivered-edit mint for a LAPSED trial must 403 here or
// nowhere. `@/lib/plan` is NOT mocked: stubbing `canCreatePost` would assert
// we called a fake, not that a lapsed trial is refused.
//
// ⚠️ THE TRIGGER MOVED 2026-08-31 (owner: *"theres no 5 posts and the trial is
// over, the person can use normal api posting, they have enough credits for 5
// boosted posts"*), and the reason code moved with it: `TRIAL_POST_CAP` →
// `TRIAL_ENDED`. Five published videos no longer refuse a delivered edit —
// which is the RIGHT answer for this origin specifically, because the edit has
// ALREADY been done by a human editor and paid for out of the trial subsidy
// (`TRIAL_FREE_EDITS`, capped separately in lib/editor/trial-subsidy.ts).
// Refusing to plan work Ripple has already bought is the one outcome nobody
// wants. A LAPSED trial is still refused, and that case is asserted first.
// ═══════════════════════════════════════════════════════════════════════════
describe("Q12.6 — the trial gate (canCreatePost)", () => {
  it("a delivered-edit mint 403s once the trial's DAYS have run out", async () => {
    seedTrialUser();
    // Nothing published — the clock alone is what refuses.
    userRows.set(CREATOR, {
      ...userRows.get(CREATOR)!,
      trialEndsAt: new Date(Date.now() - 86_400_000),
    });
    seedDelivered();
    seedCampaign();

    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });

    expect(res).toMatchObject({
      ok: false,
      status: 403,
      reason: "TRIAL_ENDED",
    });
    if (res.ok) throw new Error("unreachable");
    expect(res.message).toMatch(/free trial has ended/i);
    expect(createRowSpy).not.toHaveBeenCalled();
  });

  // ⚠️ INVERTED, NOT DELETED. It read "the 6th delivered-edit mint 403s once 5
  // trial videos have posted".
  it("a delivered edit IS planned once 5 trial videos have posted", async () => {
    seedTrialUser();
    seedPublishedPosts(TRIAL_FREE_POSTS);
    seedDelivered();
    seedCampaign();

    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });

    expect(res).toMatchObject({ ok: true, created: true });
    // The five already-posted rows, plus the 6th this minted.
    expect(postRows.size).toBe(TRIAL_FREE_POSTS + 1);
    expect(createRowSpy).toHaveBeenCalledTimes(1);
  });

  it("ANTI-VACUITY — the 5th mint still succeeds when 4 trial videos have posted", async () => {
    seedTrialUser();
    seedPublishedPosts(TRIAL_FREE_POSTS - 1);
    seedDelivered();
    seedCampaign();

    const res = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });

    expect(res).toMatchObject({ ok: true, created: true });
    expect(postRows.size).toBe(TRIAL_FREE_POSTS);
    expect(createRowSpy).toHaveBeenCalledTimes(1);
  });

  it("does NOT block a REPLAY after the trial cap is spent", async () => {
    seedDelivered();
    seedCampaign();
    const first = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(first).toMatchObject({ ok: true, created: true });

    seedTrialUser();
    seedPublishedPosts(TRIAL_FREE_POSTS);

    const second = await addDeliveredEditToPlanner({
      creatorUserId: CREATOR,
      editRequestId: REQUEST,
      campaignId: CAMPAIGN,
    });
    expect(second).toMatchObject({ ok: true, created: false });
    if (!first.ok || !second.ok) throw new Error("unreachable");
    expect(second.scheduledPostId).toBe(first.scheduledPostId);
    expect(createRowSpy).toHaveBeenCalledTimes(1);
  });
});


describe("shared creator-timezone morning after helper extraction", () => {
  it.each([
    ["Asia/Manila", "2026-09-07T02:00:00Z", "2026-09-07T01:00:00.000Z"],
    ["America/Los_Angeles", "2026-03-08T09:00:00Z", "2026-03-08T16:00:00.000Z"],
    ["America/Los_Angeles", "2026-11-01T08:30:00Z", "2026-11-01T17:00:00.000Z"],
  ])("delivered edit keeps 9am in %s", async (timeZone, now, expected) => {
    seedDelivered(); seedCampaign();
    const result = await addDeliveredEditToPlanner({ creatorUserId: CREATOR, editRequestId: REQUEST, campaignId: CAMPAIGN, timeZone, now: new Date(now) });
    expect(result).toMatchObject({ ok: true, created: true });
    if (!result.ok) throw new Error("expected planner row");
    expect((postRows.get(result.scheduledPostId)!.scheduledAt as Date).toISOString()).toBe(expected);
  });
});
