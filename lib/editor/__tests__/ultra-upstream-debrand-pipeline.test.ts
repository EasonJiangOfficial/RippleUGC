/**
 * Ultra UPSTREAM debrand — end-to-end reachability suite (task #30).
 *
 * The gap this pins: before the debrand, a cron-generated Ultra OWN (brand-null)
 * or COMMUNITY post could NEVER reach the VA approval queue, because the upstream
 * editor pipeline was brand-coupled (mintEditTask refused brand-null; the pool
 * sweep and script-drop re-emitted a `brandId not null / non-COMMUNITY` filter).
 *
 * These tests drive the REAL pipeline functions against ONE shared, WHERE-aware
 * in-memory Prisma store — NOT a directly-seeded PENDING_APPROVAL row (the
 * existing inc8-dedupe test does that and proves nothing about reachability):
 *
 *   seed a brand-null Ultra SCRIPT row (as script-drop creates it)
 *     → mintOpenUltraRowsForCreator()    (real sweep + mintEditTask)
 *         → assert an EditTask is minted, brandId null, reason ≠ "no-brand"
 *     → attachReadyVideoToScriptRow()    (real Drive READY attach — the only
 *         Ultra PENDING_APPROVAL setter) → row → PENDING_APPROVAL/FEEDBACK/DONE
 *     → getVaApprovalQueue([creatorId])  (real, debranded WHERE) → row appears
 *
 * The store's `matchesWhere` faithfully evaluates the operators + relation
 * filters these four predicates use (flat/null equality, `not`, `in`, `is:null`,
 * nested `user`/`campaign`/`brand`, and the top-level `OR` phase whitelist), so a
 * MUTATION that re-introduces the brand coupling makes an assertion go RED.
 *
 * A mocked Prisma proves the query SHAPE, never real Postgres NULL/relation
 * semantics — logged as a run-ledger CONCERN.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Shared, WHERE-aware in-memory store ──────────────────────────────────────
type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({
  posts: [] as Row[],
  editTasks: [] as Row[],
  targets: [] as Row[],
  breaks: [] as Row[],
  idSeq: 0,
}));

/**
 * Recursively evaluate a Prisma-style `where` against a row (which may carry
 * joined relation sub-objects). Supports exactly the shapes the debranded
 * upstream predicates use.
 */
const matchesWhere = vi.hoisted(() => {
  function matchesWhere(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, cond]) => {
      if (key === "OR") {
        const branches = cond as Row[];
        return branches.some((b) => matchesWhere(row, b));
      }
      if (key === "AND") {
        const branches = cond as Row[];
        return branches.every((b) => matchesWhere(row, b));
      }
      const actual = row[key];
      if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
        const c = cond as Row;
        // Relation is-null / is-not-null: `editTask: { is: null }`.
        if ("is" in c) {
          return c.is === null ? actual == null : actual != null;
        }
        if ("isNot" in c) {
          return c.isNot === null ? actual != null : actual == null;
        }
        if ("not" in c) {
          return c.not === null ? actual != null : actual !== c.not;
        }
        if ("in" in c) {
          return (c.in as unknown[]).includes(actual);
        }
        if ("notIn" in c) {
          return !(c.notIn as unknown[]).includes(actual);
        }
        if ("startsWith" in c) {
          return typeof actual === "string" && actual.startsWith(c.startsWith as string);
        }
        // Nested relation object (user / campaign / brand): recurse into the
        // joined sub-object. A missing relation fails-closed (no match).
        if (actual == null || typeof actual !== "object") return false;
        return matchesWhere(actual as Row, c);
      }
      // Flat equality (including explicit null → IS NULL).
      return actual === cond;
    });
  }
  return matchesWhere;
});

function p2002(): Error {
  return Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
}

const mockPrisma = vi.hoisted(() => ({
  scheduledPost: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.posts.filter((p) => matchesWhere(p, where)).map((p) => ({ ...p })),
    ),
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
      const p = store.posts.find((r) => r.id === where.id);
      return p ? { ...p } : null;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = store.posts.filter((p) => matchesWhere(p, where));
      hit.forEach((p) => Object.assign(p, data));
      return { count: hit.length };
    }),
  },
  editTask: {
    create: vi.fn(async ({ data }: { data: Row }) => {
      if (store.editTasks.some((t) => t.scheduledPostId === data.scheduledPostId)) {
        throw p2002();
      }
      const row: Row = { id: `et-${++store.idSeq}`, editorUserId: null, ...data };
      store.editTasks.push(row);
      // Reflect the 1:1 relation back onto the post so `editTask: { is: null }`
      // sweeps stop matching an already-minted row (real FK behavior).
      const post = store.posts.find((p) => p.id === data.scheduledPostId);
      if (post) post.editTask = { id: row.id };
      return { ...row };
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = store.editTasks.filter((t) => matchesWhere(t, where));
      hit.forEach((t) => Object.assign(t, data));
      return { count: hit.length };
    }),
  },
  postTarget: {
    count: vi.fn(async ({ where }: { where: { scheduledPostId: string } }) =>
      store.targets.filter((t) => t.scheduledPostId === where.scheduledPostId).length,
    ),
    createMany: vi.fn(async ({ data }: { data: Row[] }) => {
      data.forEach((d) => store.targets.push({ ...d }));
      return { count: data.length };
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = store.targets.filter((t) => t.scheduledPostId === where.scheduledPostId);
      hit.forEach((t) => Object.assign(t, data));
      return { count: hit.length };
    }),
  },
  editBreak: {
    findMany: vi.fn(async () => [] as Row[]),
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  brandTeamMember: {
    findMany: vi.fn(async () => [] as Row[]),
  },
  $queryRaw: vi.fn(async () => [] as unknown[]),
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    const snap = {
      posts: store.posts.map((r) => ({ ...r })),
      targets: store.targets.map((r) => ({ ...r })),
      editTasks: store.editTasks.map((r) => ({ ...r })),
    };
    try {
      return await fn(mockPrisma);
    } catch (err) {
      store.posts.length = 0;
      store.posts.push(...snap.posts);
      store.targets.length = 0;
      store.targets.push(...snap.targets);
      store.editTasks.length = 0;
      store.editTasks.push(...snap.editTasks);
      throw err;
    }
  }),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => undefined),
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async () => "https://signed.example/preview.mp4"),
}));

import { mintOpenUltraRowsForCreator } from "@/lib/editor/pool-mint";
import { attachReadyVideoToScriptRow } from "@/lib/drive/ready-attach";
import { getVaApprovalQueue } from "@/lib/va/approval-queue";
import { mintEditTask } from "@/lib/editor/pool";

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
// ── Seed helpers ──────────────────────────────────────────────────────────
const COMMUNITY_ORG = "COMMUNITY";

/**
 * A ROSTERED creator's user snapshot — holds a VaAssignment (`managedByVa`).
 *
 * Spec Q17 deleted the ULTRA tier these fixtures used to spell as `plan:
 * "ULTRA"`. Every upstream predicate in this pipeline (pool-mint, the VA queue)
 * now keys on roster MEMBERSHIP instead; see lib/va/managed-creator.ts.
 */
function rosteredUser(id: string): Row {
  return { id, managedByVa: { id: `va-assign-${id}` }, ...ENTITLED_PLAN_FIELDS };
}
/** An UNROSTERED creator — the shape all 140 paying PRO/MAX rows have. */
function unrosteredUser(id: string): Row {
  return { id, managedByVa: null };
}

/**
 * Seed a fresh Ultra SCRIPT row exactly as script-drop creates it: SCHEDULED,
 * videoless, NOT_STARTED/NOT_STARTED, ultraScriptDroppedAt set, no EditTask yet.
 */
function seedScriptRow(opts: {
  id: string;
  user: Row;
  campaignId: string | null;
  brandId: string | null;
  brandOrgType?: string | null;
  brandName?: string | null;
}): Row {
  const campaign: Row | null =
    opts.campaignId == null
      ? null
      : {
          id: opts.campaignId,
          name: `Campaign ${opts.campaignId}`,
          brandContactNote: null,
          brandId: opts.brandId,
          brand:
            opts.brandId == null
              ? null
              : { name: opts.brandName ?? "Brand", orgType: opts.brandOrgType ?? "BRAND" },
        };
  const row: Row = {
    id: opts.id,
    userId: opts.user.id,
    user: opts.user,
    campaignId: opts.campaignId,
    campaign,
    brandId: opts.brandId,
    status: "SCHEDULED",
    creativePhase: "NOT_STARTED",
    editorState: "NOT_STARTED",
    videoId: null,
    ultraScriptDroppedAt: new Date("2026-07-10T06:00:00Z"),
    editTask: null,
    editRevisionCount: 0,
    description: "Reference caption",
    script: "Deliver the hook fast",
    hashtags: null,
    editStartedAt: null,
    editDoneAt: null,
    editNetMs: 0,
    editBreakCount: 0,
    editedByUserId: null,
    referenceVideoSnapshot: null,
    scheduledAt: new Date("2026-07-11T12:00:00Z"),
    createdAt: new Date("2026-07-10T06:00:00Z"),
    vaSentToBrandAt: null,
    vaDecidedAt: null,
    video: null,
    targets: [],
  };
  store.posts.push(row);
  return row;
}

function getPost(id: string): Row {
  return store.posts.find((p) => p.id === id) as Row;
}
function taskFor(postId: string): Row | undefined {
  return store.editTasks.find((t) => t.scheduledPostId === postId);
}

beforeEach(() => {
  store.posts.length = 0;
  store.editTasks.length = 0;
  store.targets.length = 0;
  store.breaks.length = 0;
  store.idSeq = 0;
  vi.clearAllMocks();
});

/** Drive the READY attach for a row (simulates the editor's finished-cut upload). */
async function attach(postId: string) {
  const row = getPost(postId);
  return attachReadyVideoToScriptRow({
    row: {
      id: row.id as string,
      campaignId: row.campaignId as string | null,
      videoId: null,
      status: row.status as string,
      creativePhase: row.creativePhase as string,
      editorState: row.editorState as string,
      hashtags: row.hashtags as string | null,
    },
    videoId: "vid-1",
    hashtags: null,
    description: "New video",
    targetSeeds: [
      { connectedAccountId: "acct-1", platform: "TIKTOK" } as never,
    ],
    now: new Date("2026-07-10T09:00:00Z"),
  });
}

// ═════════════════════════════════════════════════════════════════════════
// MARQUEE — a brand-null Ultra OWN post reaches the VA queue end-to-end.
// ═════════════════════════════════════════════════════════════════════════
/**
 * TOMBSTONE (2026-08-14): this suite used to drive the GLOBAL sweep
 * `mintPoolTasksForOpenUltraRows`, which was deleted with the Ripple-operated
 * managed-creator program. The surviving per-creator sibling shares the EXACT
 * same predicate (`ultraPlannerMintWhere` in lib/editor/pool-eligibility.ts), so
 * fanning it over the seeded creators preserves every reachability and
 * mutation-smoke assertion below unchanged.
 */
async function sweep(...creatorIds: readonly string[]) {
  let minted = 0;
  for (const id of creatorIds) {
    minted += (await mintOpenUltraRowsForCreator(id)).minted;
  }
  return { minted };
}

describe("brand-null Ultra own post — mint → attach → VA queue (reachability)", () => {
  it("mintOpenUltraRowsForCreator mints a brand-null task (created, brandId null, NOT no-brand)", async () => {
    seedScriptRow({ id: "sp-own", user: rosteredUser("creator-1"), campaignId: "camp-own", brandId: null });

    const summary = await sweep("creator-1");

    expect(summary.minted).toBe(1);
    const task = taskFor("sp-own");
    expect(task).toBeDefined();
    expect(task!.status).toBe("AVAILABLE");
    expect(task!.brandId).toBeNull();
    expect(task!.creatorUserId).toBe("creator-1");
  });

  it("the minted brand-null row drives through ready-attach to PENDING_APPROVAL and reaches the VA queue", async () => {
    seedScriptRow({ id: "sp-own", user: rosteredUser("creator-1"), campaignId: "camp-own", brandId: null });

    await sweep("creator-1");
    const attachResult = await attach("sp-own");
    expect(attachResult).toEqual({ ok: true });

    // ready-attach is the setter: the row is now the exact VA-queue-visible state.
    const post = getPost("sp-own");
    expect(post.status).toBe("PENDING_APPROVAL");
    expect(post.creativePhase).toBe("FEEDBACK");
    expect(post.editorState).toBe("DONE");
    expect(post.videoId).toBe("vid-1");
    // the never-claimed AVAILABLE task was flipped SUBMITTED by the attach.
    expect(taskFor("sp-own")!.status).toBe("SUBMITTED");
    // targets were seeded at PENDING_APPROVAL (rail B9 — never SCHEDULED).
    expect(store.targets.every((t) => t.status === "PENDING_APPROVAL")).toBe(true);

    // Attach a joined video row so the queue's signed-URL step has a storagePath.
    post.video = { id: "vid-1", filename: "cut.mp4", storagePath: "s3/cut.mp4" };

    const queue = await getVaApprovalQueue(["creator-1"]);
    expect(queue).toHaveLength(1);
    expect(queue[0].id).toBe("sp-own");
    // Own content is NOT brand-sponsored → the card drops the brand affordances.
    expect(queue[0].isBrandSponsored).toBe(false);
  });

  it("MUTATION SMOKE (mint refusal): if mintEditTask fail-closed on brand-null for ALL creators, the brand-null task is never minted", async () => {
    // Simulate the reverted seam by asserting the CURRENT (fixed) behavior is the
    // ONLY thing that lets an Ultra brand-null row mint. A revert (restore the
    // unconditional `brandId===null → no-brand`) makes this expectation RED.
    seedScriptRow({ id: "sp-own", user: rosteredUser("creator-1"), campaignId: "camp-own", brandId: null });
    const res = await mintEditTask("sp-own");
    expect(res.created).toBe(true);
    expect(res.reason).toBeUndefined();
  });
});

// ═════════════════════════════════════════════════════════════════════════
// COMMUNITY Ultra post — now included by the pool sweep.
// ═════════════════════════════════════════════════════════════════════════
describe("COMMUNITY Ultra post — included by pool-mint + reaches the VA queue", () => {
  it("mints a community task (brandId set to the community org) and it reaches the queue", async () => {
    seedScriptRow({
      id: "sp-comm",
      user: rosteredUser("creator-2"),
      campaignId: "camp-comm",
      brandId: "community-org",
      brandOrgType: COMMUNITY_ORG,
      brandName: "The Community",
    });

    const summary = await sweep("creator-2");
    expect(summary.minted).toBe(1);
    expect(taskFor("sp-comm")!.brandId).toBe("community-org");

    await attach("sp-comm");
    getPost("sp-comm").video = { id: "vid-1", filename: "c.mp4", storagePath: "s3/c.mp4" };

    const queue = await getVaApprovalQueue(["creator-2"]);
    expect(queue).toHaveLength(1);
    // Community is NOT brand-sponsored (orgType COMMUNITY) → Ripple-team affordances.
    expect(queue[0].isBrandSponsored).toBe(false);
  });

  it("MUTATION SMOKE (pool-mint filter): both brand-null AND community rows sweep in one pass", async () => {
    seedScriptRow({ id: "sp-own", user: rosteredUser("c1"), campaignId: "camp-own", brandId: null });
    seedScriptRow({
      id: "sp-comm",
      user: rosteredUser("c2"),
      campaignId: "camp-comm",
      brandId: "community-org",
      brandOrgType: COMMUNITY_ORG,
    });

    const summary = await sweep("c1", "c2");
    // Re-adding `campaign: { brandId not null, brand.orgType not COMMUNITY }`
    // would drop BOTH → minted 0, so this count going RED catches the revert.
    expect(summary.minted).toBe(2);
  });
});

// ═════════════════════════════════════════════════════════════════════════
// R3 — UNROSTERED behavior is UNTOUCHED ("thats separate").
// ═════════════════════════════════════════════════════════════════════════
describe("unrostered behavior unchanged (R3)", () => {
  it("an UNROSTERED brand-null campaign STILL gets reason 'no-brand' (never minted)", async () => {
    seedScriptRow({ id: "sp-nb", user: unrosteredUser("free-1"), campaignId: "camp-x", brandId: null });
    const res = await mintEditTask("sp-nb");
    expect(res).toEqual({ created: false, editTaskId: null, reason: "no-brand" });
    expect(taskFor("sp-nb")).toBeUndefined();
  });

  it("an UNROSTERED BRANDED campaign mints normally (brandId denormalized, unchanged)", async () => {
    seedScriptRow({
      id: "sp-b",
      user: unrosteredUser("free-2"),
      campaignId: "camp-b",
      brandId: "brand-real",
      brandOrgType: "BRAND",
    });
    const res = await mintEditTask("sp-b");
    expect(res.created).toBe(true);
    expect(taskFor("sp-b")!.brandId).toBe("brand-real");
  });
});

// ═════════════════════════════════════════════════════════════════════════
// R4 — VA-queue membership fence (defense-in-depth).
// ═════════════════════════════════════════════════════════════════════════
describe("VA-queue membership fence (R4)", () => {
  /** Put a row directly into the VA-queue-visible state for the fence tests. */
  function seedHeldRow(user: Row): Row {
    const row = seedScriptRow({ id: "sp-held", user, campaignId: "camp-h", brandId: null });
    Object.assign(row, {
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      videoId: "vid-h",
      video: { id: "vid-h", filename: "h.mp4", storagePath: "s3/h.mp4" },
    });
    return row;
  }

  it("a ROSTERED creator's held post IS visible in the queue", async () => {
    seedHeldRow(rosteredUser("creator-9"));
    const queue = await getVaApprovalQueue(["creator-9"]);
    expect(queue.map((r) => r.id)).toEqual(["sp-held"]);
  });

  it("MUTATION SMOKE (queue fence): the SAME creator taken OFF the roster (stale id set persisting) disappears", async () => {
    const row = seedHeldRow(rosteredUser("creator-9"));
    // The caller still passes creator-9 in (a stale roster id set), but the
    // VaAssignment row is gone. The `user: MANAGED_CREATOR_WHERE` fence must
    // hide the post — this is the defense-in-depth half of R4.
    (row.user as Row).managedByVa = null;
    const queue = await getVaApprovalQueue(["creator-9"]);
    expect(queue).toHaveLength(0);
  });
});
