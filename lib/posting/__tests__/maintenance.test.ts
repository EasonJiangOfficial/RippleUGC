/**
 * POSTING MAINTENANCE MODE — the publish kill switch (lib/posting/maintenance.ts).
 *
 * Two halves, and the SECOND half is the important one:
 *   1. Switch ON  → every publish seam refuses, says why, and leaves the row
 *                   untouched (never FAILED, never CANCELLED, never deleted).
 *   2. Switch OFF → every seam behaves EXACTLY as before. This is the test that
 *                   stops a temporary outage becoming a permanent one.
 *
 * The worker's own guard cannot be exercised here: worker/index.ts constructs
 * BullMQ Workers and a live Redis connection at module load and cannot be
 * imported into vitest. It is pinned at SOURCE level instead, the same
 * technique as worker/__tests__/editor-hold-publish.test.ts.
 * SIMULATION CAVEAT: that half asserts the source encodes the guard in the
 * right place, not the worker's runtime behavior against Postgres/Redis.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  isPostingPaused,
  assertPublishingAllowed,
  PostingPausedError,
  POSTING_PAUSED_MESSAGE,
  POSTING_PAUSED_STATUS,
  postingPausedResponseBody,
} from "@/lib/posting/maintenance";

// ─── mocks for the DB/queue-backed seams ─────────────────────────────────────
// Each mock declares the ARGUMENTS it receives, not just its return value.
// `vi.fn(async () => ...)` has a zero-length parameter tuple, so
// `mock.calls[0][0]` is a compile error (TS2493/TS2352) even though the call
// really does carry an argument at runtime. Typing the parameters is what lets
// the assertions below read the recorded arguments directly.
type PrismaQueryArgs = {
  where?: Record<string, unknown>;
  data?: Record<string, unknown>;
  select?: Record<string, unknown>;
  include?: Record<string, unknown>;
  take?: number;
  orderBy?: unknown;
};

const mockPostUpdateMany = vi.fn(async (_args: PrismaQueryArgs) => ({
  count: 1,
}));
const mockTargetFindMany = vi.fn(async (_args: PrismaQueryArgs) => []);
const mockPostFindFirst = vi.fn(async (_args: PrismaQueryArgs) => null);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      updateMany: mockPostUpdateMany,
      findFirst: mockPostFindFirst,
    },
    postTarget: {
      findMany: mockTargetFindMany,
      updateMany: vi.fn(async (_args: PrismaQueryArgs) => ({ count: 0 })),
    },
    postLog: { create: vi.fn(async (_args: PrismaQueryArgs) => ({})) },
  },
}));

const mockQueueAdd = vi.fn(
  async (_name: string, _data?: unknown, _opts?: unknown) => ({ id: "job-1" }),
);
vi.mock("@/lib/queue", () => ({
  postQueue: { add: mockQueueAdd },
  enqueuePostReminder: vi.fn(async () => {}),
  enqueueRetryTarget: vi.fn(async () => {}),
}));

vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(async () => {}),
    resolveAlert: vi.fn(async () => {}),
  }),
);
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://cdn/${p}` }));
vi.mock("@/lib/publish-guard", () => ({
  verifyTargetCampaignIntact: async () => ({ intact: true }),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/providers", () => ({ publishForAccount: vi.fn() }));

const ORIGINAL = process.env.POSTING_PAUSED;

function pause() {
  process.env.POSTING_PAUSED = "true";
}
function resume() {
  delete process.env.POSTING_PAUSED;
}

beforeEach(() => {
  vi.clearAllMocks();
  resume();
});
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.POSTING_PAUSED;
  else process.env.POSTING_PAUSED = ORIGINAL;
});

// ─── the switch itself ───────────────────────────────────────────────────────
describe("isPostingPaused — a brake must be PULLED, never engage itself", () => {
  it("is OFF when the env var is absent (the normal, shipped-today state)", () => {
    resume();
    expect(isPostingPaused()).toBe(false);
  });

  it("is ON only for the exact string \"true\"", () => {
    process.env.POSTING_PAUSED = "true";
    expect(isPostingPaused()).toBe(true);
  });

  it.each(["false", "1", "yes", "TRUE", "", "  true  "])(
    "stays OFF for %o so a typo cannot halt posting",
    (value) => {
      process.env.POSTING_PAUSED = value;
      expect(isPostingPaused()).toBe(false);
    },
  );

  it("is read per call, not captured at module load", () => {
    resume();
    expect(isPostingPaused()).toBe(false);
    pause();
    expect(isPostingPaused()).toBe(true);
    resume();
    expect(isPostingPaused()).toBe(false);
  });
});

describe("assertPublishingAllowed", () => {
  it("throws a PostingPausedError carrying the creator-facing sentence", () => {
    pause();
    expect(() => assertPublishingAllowed()).toThrow(PostingPausedError);
    try {
      assertPublishingAllowed();
    } catch (err) {
      expect((err as Error).message).toBe(POSTING_PAUSED_MESSAGE);
      expect((err as PostingPausedError).status).toBe(503);
    }
  });

  it("does nothing while the switch is OFF", () => {
    resume();
    expect(() => assertPublishingAllowed()).not.toThrow();
  });
});

describe("the refusal is legible, never a silent no-op", () => {
  it("names what broke, that plans are saved, and that nothing is lost", () => {
    expect(POSTING_PAUSED_MESSAGE).toMatch(/paused for maintenance/i);
    expect(POSTING_PAUSED_MESSAGE).toMatch(/plan is saved/i);
    expect(POSTING_PAUSED_MESSAGE).toMatch(/nothing/i);
    // No em dashes (owner style rule).
    expect(POSTING_PAUSED_MESSAGE).not.toContain("—");
  });

  it("returns a 503 body in the `{ error }` shape the posts routes already use", () => {
    expect(POSTING_PAUSED_STATUS).toBe(503);
    expect(postingPausedResponseBody()).toEqual({
      error: POSTING_PAUSED_MESSAGE,
      code: "POSTING_PAUSED",
    });
  });
});

// ─── retryPublishTarget: "Post again" / the emailed retry link ────────────────
describe("retryPublishTarget", () => {
  it("ON: refuses with 503 + the message, and touches NO row", async () => {
    pause();
    const { retryPublishTarget } = await import("@/lib/posts/retry-publish");
    const result = await retryPublishTarget({ postId: "p1", targetId: "t1" });

    expect(result).toEqual({
      ok: false,
      status: 503,
      error: POSTING_PAUSED_MESSAGE,
    });
    // The guard is the FIRST statement: nothing was even read, so nothing
    // could have been marked FAILED or had its autoRetryAt consumed.
    expect(mockPostFindFirst).not.toHaveBeenCalled();
  });

  it("OFF: runs exactly as before (reaches the DB and 404s an unknown post)", async () => {
    resume();
    const { retryPublishTarget } = await import("@/lib/posts/retry-publish");
    const result = await retryPublishTarget({ postId: "p1", targetId: "t1" });

    expect(mockPostFindFirst).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: false, status: 404, error: "Post not found" });
  });
});

// ─── recover-scheduled: the sweep that makes SCHEDULED rows survive ──────────
describe("reEnqueueScheduledPublish", () => {
  const opts = {
    postId: "p1",
    expectedPublishJobId: "job-old",
    scheduledAt: new Date("2026-08-19T10:00:00Z"),
    now: Date.parse("2026-08-19T11:00:00Z"),
    reason: "overdue",
  };

  it("ON: declines without touching publishJobId or the queue", async () => {
    pause();
    const { reEnqueueScheduledPublish } = await import(
      "@/lib/posts/recover-scheduled"
    );
    await expect(reEnqueueScheduledPublish(opts)).resolves.toBe(false);

    // The row is left EXACTLY as it was: still SCHEDULED, still overdue, still
    // holding its old publishJobId. Recovery is deferred, never abandoned.
    expect(mockPostUpdateMany).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("OFF: recovers the row exactly as before (CAS then enqueue)", async () => {
    resume();
    const { reEnqueueScheduledPublish } = await import(
      "@/lib/posts/recover-scheduled"
    );
    await expect(reEnqueueScheduledPublish(opts)).resolves.toBe(true);

    expect(mockPostUpdateMany).toHaveBeenCalledTimes(1);
    const cas = mockPostUpdateMany.mock.calls[0][0];
    // Still the compare-and-swap that makes a double-post impossible.
    expect(cas.where).toMatchObject({
      id: "p1",
      status: "SCHEDULED",
      publishJobId: "job-old",
    });
    expect(mockQueueAdd).toHaveBeenCalledTimes(1);
    expect(mockQueueAdd.mock.calls[0][0]).toBe("publish-post");
  });
});

// ─── cap-deferred retry sweep ────────────────────────────────────────────────
describe("recoverCapDeferredTargets", () => {
  it("ON: bails before the claim that would consume autoRetryAt", async () => {
    pause();
    const { recoverCapDeferredTargets } = await import(
      "@/lib/posts/cap-retry-sweep"
    );
    const result = await recoverCapDeferredTargets(Date.now());

    expect(result.attempted).toBe(0);
    expect(result.republished).toBe(0);
    expect(result.gaveUp).toBe(0);
    expect(result.republishedTargetIds).toEqual([]);
    expect(mockTargetFindMany).not.toHaveBeenCalled();
  });

  it("OFF: sweeps as before", async () => {
    resume();
    const { recoverCapDeferredTargets } = await import(
      "@/lib/posts/cap-retry-sweep"
    );
    await recoverCapDeferredTargets(Date.now());
    expect(mockTargetFindMany).toHaveBeenCalledTimes(1);
  });
});

// ─── SOURCE PINS ─────────────────────────────────────────────────────────────
// worker/index.ts cannot be imported (BullMQ + Redis at module load), and the
// API route modules pull in the whole Next server stack, so the wiring is
// pinned at source level. These are the assertions that stop the guard being
// silently deleted or moved somewhere it no longer protects the row.
function src(...parts: string[]): string {
  return readFileSync(join(process.cwd(), ...parts), "utf8");
}

describe("worker publish processor (source pin)", () => {
  const worker = src("worker", "index.ts");

  it("imports the switch", () => {
    expect(worker).toContain(
      'import { isPostingPaused } from "@/lib/posting/maintenance";',
    );
  });

  it("checks it inside the publish-post processor", () => {
    expect(worker).toMatch(/if \(isPostingPaused\(\)\) \{/);
  });

  it("RETURNS rather than throwing, so BullMQ attempts are not burned", () => {
    const guard = worker.slice(
      worker.indexOf("if (isPostingPaused()) {"),
      worker.indexOf("\n    }", worker.indexOf("if (isPostingPaused()) {")) + 6,
    );
    expect(guard).toContain("return;");
    expect(guard).not.toContain("throw");
  });

  it("runs BEFORE the SCHEDULED -> PUBLISHING claim, so no row is moved", () => {
    const guardAt = worker.indexOf("if (isPostingPaused()) {");
    const claimAt = worker.indexOf('status: "PUBLISHING"');
    expect(guardAt).toBeGreaterThan(-1);
    expect(claimAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(claimAt);
  });

  it("never marks a row FAILED or CANCELLED in the guard", () => {
    const guard = worker.slice(
      worker.indexOf("if (isPostingPaused()) {"),
      worker.indexOf("\n    }", worker.indexOf("if (isPostingPaused()) {")) + 6,
    );
    expect(guard).not.toContain('status: "FAILED"');
    expect(guard).not.toContain('status: "CANCELLED"');
    // No DB access at all in the guard, so no row can be mutated by it.
    expect(guard).not.toContain("prisma.");
  });
});

describe("API refusals (source pins)", () => {
  it("POST /api/posts refuses the enqueue, AFTER the row is created", () => {
    const route = src("app", "api", "posts", "route.ts");
    expect(route).toContain("} else if (isPostingPaused()) {");
    expect(route).toContain("postingPausedResponseBody()");
    // The refusal must sit after the create, so the creator keeps their work.
    expect(route.indexOf("prisma.scheduledPost.create")).toBeLessThan(
      route.indexOf("} else if (isPostingPaused()) {"),
    );
  });

  it("PATCH /api/posts/[id] refuses only the publish-committing fields", () => {
    const route = src("app", "api", "posts", "[id]", "route.ts");
    expect(route).toContain("postNow === true ||");
    expect(route).toContain("postToAccountIds !== undefined ||");
    expect(route).toContain('nextStatus === "SCHEDULED"');
    // Planning fields must NOT appear in the refusal predicate.
    const predicate = route.slice(
      route.indexOf("isPostingPaused() &&"),
      route.indexOf("isPostingPaused() &&") + 200,
    );
    expect(predicate).not.toContain("creativePhase");
    expect(predicate).not.toContain("description");
    expect(predicate).not.toContain("sortOrder");
  });

  it("the approval door refuses an APPROVE before the SCHEDULED claim", () => {
    const messaging = src("lib", "messaging", "index.ts");
    const guardAt = messaging.indexOf("if (isPostingPaused()) {");
    const claimAt = messaging.indexOf("const claim = await prisma.scheduledPost.updateMany");
    expect(guardAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(claimAt);
    expect(messaging).toContain("POSTING_PAUSED_MESSAGE");
  });

  it("both retry entry points refuse before enqueueing", () => {
    expect(
      src("app", "api", "posts", "[id]", "retry-target", "route.ts"),
    ).toContain("if (isPostingPaused()) {");
    expect(
      src("app", "api", "posts", "[id]", "retry-link", "route.ts"),
    ).toContain("if (isPostingPaused()) return resultRedirect(req, \"failed\");");
  });
});

describe("banner wiring (source pin)", () => {
  it("is mounted from the app shell with a server-read value", () => {
    // Whitespace-collapsed so the pin survives Prettier/multi-line
    // formatting of the <AppLayout> tag. The FACT being pinned is unchanged:
    // the shell is mounted with postingPaused threaded straight from the
    // server-read isPostingPaused().
    expect(src("app", "layout.tsx").replace(/\s+/g, " ")).toContain(
      "postingPaused={isPostingPaused()}",
    );
    const layout = src("components", "layout", "AppLayout.tsx");
    expect(layout).toContain("<PostingPausedBanner paused={postingPaused} />");
  });

  it("is NOT fixed-position (must never cover the nav)", () => {
    const banner = src("components", "PostingPausedBanner.tsx");
    expect(banner).not.toMatch(/className="[^"]*\bfixed\b/);
  });

  it("is rendered outside TrialGate (never behind a plan gate)", () => {
    const layout = src("components", "layout", "AppLayout.tsx");
    expect(layout.indexOf("<PostingPausedBanner paused={postingPaused} />")).
      toBeLessThan(layout.indexOf("<TrialGate>"));
  });

  it("says planning still works and scheduled posts are safe, with no em dash", () => {
    const banner = src("components", "PostingPausedBanner.tsx");
    const copy = banner.slice(banner.indexOf("Posting is paused for maintenance."));
    expect(copy).toMatch(/plan and edit posts/i);
    expect(copy).toMatch(/already scheduled are safe/i);
    expect(copy.split("</p>")[0]).not.toContain("—");
  });
});
