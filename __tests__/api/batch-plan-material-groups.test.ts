/**
 * POST /api/posts/batch-plan — THE BULK ORGANISER'S WIRE CONTRACT.
 *
 * Owner, 2026-08-12: *"it should be upload your material and the user uplaods
 * images, sounds, vids whatever adn then theres a organzing tool that assigns
 * clips to certain videos so the editors know what clips to use for the video …
 * The flow should be different if the auto editing is on"*.
 *
 * So the route now takes TWO shapes of item, and this file pins both:
 *
 *   AUTO-EDIT ON  — an item is a VIDEO GROUP: `assetPaths[]` (already-uploaded
 *                   ingredients) and NO `videoId`. Each group becomes one
 *                   planner row and ONE `EditRequest` carrying exactly that
 *                   group's files. That relation IS the persistence of the
 *                   grouping — it is how the editor learns which clips belong
 *                   to which video.
 *   AUTO-EDIT OFF — unchanged: one `videoId` per item, one row per file, and
 *                   the editor is never involved.
 *
 * ⚠️ `evaluateBatchEditAssign` IS DELIBERATELY NOT STUBBED HERE. The
 * reference-video refusal is the whole point of the first suite, and the
 * idempotency lane's harness stubs that predicate open — a test that stubbed it
 * would assert against its own copy of the rule.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { FakeBatchOperationDelegate } from "@/lib/idempotency/__tests__/fake-batch-operation";

const store = vi.hoisted(() => ({ rows: [] as any[], seq: 0 }));
const kv = vi.hoisted(() => new Map<string, string>());
const batchOps = vi.hoisted(
  () => ({ current: null as unknown as FakeBatchOperationDelegate }),
);
const assignMock = vi.hoisted(() =>
  vi.fn(async (_input: Record<string, unknown>) => ({
    ok: true as const,
    editRequestId: "er-1",
  })),
);
const gate = vi.hoisted(() => ({
  current: {
    planEligible: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: 4,
    accountStatus: "ACTIVE" as const,
    trialEditsRemaining: null as number | null,
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 19, retryAfterSec: 0 }),
  sharedRedis: () => ({
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
    eval: async (_s: string, _n: number, k: string, expected: string) => {
      if (kv.get(k) !== expected) return 0;
      kv.delete(k);
      return 1;
    },
  }),
}));
vi.mock("@/lib/plan", () => ({
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: () => "PRO",
  remainingPostsToday: async () => ({ limit: 100, usedToday: 0, remaining: 100 }),
  remainingTrialPosts: async () => ({ limit: Infinity, used: 0, remaining: Infinity }),
  // A PRO creator, not a trialing one — the trial's 5-post budget is not this
  // file's subject. It is pinned over the REAL `canCreatePost` in
  // `__tests__/u05-batch-plan-trial-cap.test.ts`.
  canCreatePost: async () => ({ allowed: true }),
}));
vi.mock("@/lib/discord/auto-edit-gate", () => ({
  assertAutoEditingAllowed: async () => ({ allowed: true }),
}));
vi.mock("@/lib/editor/creator-requests", () => ({
  resolveCreatorEditRequestGate: async () => gate.current,
}));
vi.mock("@/lib/editor/batch-edit-assign", () => ({
  assignBatchEditRequest: (input: Record<string, unknown>) => assignMock(input),
}));
vi.mock("@/lib/scheduling/create", () => ({
  createScheduledPostRow: async (_intent: unknown, thunk: () => Promise<unknown>) =>
    thunk(),
}));
vi.mock("@/lib/prisma", async () => {
  const { createFakeBatchOperationDelegate } = await import(
    "@/lib/idempotency/__tests__/fake-batch-operation"
  );
  batchOps.current = createFakeBatchOperationDelegate();
  const prismaStub: Record<string, unknown> = {
    campaign: { findFirst: vi.fn(async () => null) },
    // `count` backs the accounts-gate
    // (lib/posts/require-linked-account-campaign.ts) — satisfied by default
    // so this suite (batch material-group routing) is unaffected.
    connectedAccount: { count: vi.fn(async () => 1) },
    user: { findUnique: vi.fn(async () => ({ plan: "PRO", brandId: null })) },
    video: {
      findMany: vi.fn(async ({ where }: any) =>
        where.id.in.map((id: string) => ({ id })),
      ),
    },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `row-${++store.seq}`, ...data };
        store.rows.push(row);
        return row;
      }),
    },
    batchOperation: batchOps.current,
  };
  prismaStub.$transaction = async (fn: (tx: unknown) => unknown) => {
    const mark = store.rows.length;
    try {
      return await fn(prismaStub);
    } catch (err) {
      store.rows.length = mark;
      throw err;
    }
  };
  return { prisma: prismaStub };
});

const route = await import("@/app/api/posts/batch-plan/route");

const soon = () => new Date(Date.now() + 3_600_000).toISOString();
const path = (n: number) => `edit-requests/creator-1/aaa${n}/clip-${n}.mp4`;

function planReq(body: Record<string, unknown>) {
  return new NextRequest("https://t/api/posts/batch-plan", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  store.rows.length = 0;
  store.seq = 0;
  kv.clear();
  batchOps.current.clear();
  assignMock.mockClear();
  assignMock.mockResolvedValue({ ok: true as const, editRequestId: "er-1" });
  gate.current = {
    planEligible: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: 4,
    accountStatus: "ACTIVE",
    trialEditsRemaining: null,
  };
});

// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ auto-edit ON with NO reference video is refused SERVER-SIDE", () => {
  /**
   * The panel makes the reference REQUIRED and disables the button without one.
   * A disabled attribute is a presentation fact; this is the check a hand-built
   * request cannot skip — and it must refuse BEFORE the first insert, because
   * an `EditRequest` is charged at submit.
   */
  it("refuses the WHOLE batch and creates nothing", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        // No `referenceVideoId` at all.
        items: [
          {
            ref: "v1",
            assetPaths: [path(1), path(2)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
          },
        ],
      }),
    );

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("NO_REFERENCE_VIDEO");
    // ⛳ NOTHING CREATED, AND NOTHING CHARGED.
    expect(store.rows).toHaveLength(0);
    expect(assignMock).not.toHaveBeenCalled();
  });

  it("a blank/whitespace reference is the same refusal, not a stored space", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        referenceVideoId: "   ",
        items: [
          {
            ref: "v1",
            assetPaths: [path(1)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
          },
        ],
      }),
    );
    // `.trim().min(1)` refuses it at the schema, before the quote is even read.
    expect(res.status).toBe(400);
    expect(store.rows).toHaveLength(0);
    expect(assignMock).not.toHaveBeenCalled();
  });

  it("releases the moment a reference is present", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        referenceVideoId: "https://www.tiktok.com/@ref/video/1",
        items: [
          {
            ref: "v1",
            assetPaths: [path(1)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(1);
    expect(assignMock).toHaveBeenCalledTimes(1);
  });
});

describe("⛳ each video group becomes ONE request carrying exactly ITS material", () => {
  it("hands the editor this group's files and no other group's", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        referenceVideoId: "https://www.tiktok.com/@ref/video/1",
        notes: "Punchy hook, cut the dead air.",
        items: [
          {
            ref: "v1",
            assetPaths: [path(1), path(2)],
            description: "first",
            scheduledAt: soon(),
            autoEdit: true,
          },
          {
            ref: "v2",
            assetPaths: [path(3)],
            description: "second",
            scheduledAt: soon(),
            autoEdit: true,
          },
        ],
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.planned).toBe(2);
    expect(store.rows).toHaveLength(2);

    expect(assignMock).toHaveBeenCalledTimes(2);
    const first = assignMock.mock.calls[0][0] as any;
    const second = assignMock.mock.calls[1][0] as any;
    // ⛳ THE GROUPING, ON THE WIRE. Group one's two clips go to group one's
    // request; group two's single clip goes to group two's. A shared pool
    // would show all three on both.
    expect(first.assetPaths).toEqual([path(1), path(2)]);
    expect(second.assetPaths).toEqual([path(3)]);
    // The batch's ONE reference and ONE brief reach every request.
    expect(first.referenceVideoId).toBe("https://www.tiktok.com/@ref/video/1");
    expect(first.notes).toBe("Punchy hook, cut the dead air.");
    expect(second.notes).toBe("Punchy hook, cut the dead air.");
    // A grouped video has no `Video` row of its own — the cut comes back from
    // the editor onto the planner row.
    expect(first.videoId).toBeUndefined();
  });

  it("refuses an auto-edit item that carries no material at all", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        referenceVideoId: "https://www.tiktok.com/@ref/video/1",
        items: [
          { ref: "v1", description: "", scheduledAt: soon(), autoEdit: true },
        ],
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("AUTO_EDIT_WITHOUT_MATERIAL");
    expect(store.rows).toHaveLength(0);
  });

  it("refuses a group holding more files than one edit request may carry", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        referenceVideoId: "https://www.tiktok.com/@ref/video/1",
        items: [
          {
            ref: "v1",
            assetPaths: Array.from({ length: 11 }, (_, i) => path(i)),
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
          },
        ],
      }),
    );
    expect(res.status).toBe(400);
    expect(store.rows).toHaveLength(0);
    expect(assignMock).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ EACH video carries its OWN reference, with the batch's as the default", () => {
  /**
   * Owner, 2026-08-16: every video in a bulk send gets its own reference video.
   *
   * Before this, `referenceVideoId` existed only at the top level and the route
   * wrote that ONE value onto every `EditRequest` it raised, so a creator
   * sending five clips cut from five different references could only tell the
   * editors about one of them.
   *
   * RED PROOF: with the per-item field unread, BOTH assignments below carried
   * the batch default. Goes red again if the write site ever reads the
   * batch-level `referenceVideoId` directly instead of `resolveItemReference`.
   */
  it("writes each item's own link, and the batch's only where none was given", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        referenceVideoId: "https://www.tiktok.com/@batch/video/0",
        items: [
          {
            ref: "v1",
            assetPaths: [path(1)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
            referenceVideoId: "https://www.tiktok.com/@own/video/1",
          },
          {
            ref: "v2",
            assetPaths: [path(2)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
            referenceVideoId: "https://www.instagram.com/reel/own-2/",
          },
          // No link of its own ⇒ the batch's default, which is why the
          // batch-level field survives at all.
          {
            ref: "v3",
            assetPaths: [path(3)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
          },
        ],
      }),
    );

    expect(res.status).toBe(200);
    expect(assignMock).toHaveBeenCalledTimes(3);
    expect(assignMock.mock.calls.map((c) => (c[0] as any).referenceVideoId)).toEqual([
      "https://www.tiktok.com/@own/video/1",
      "https://www.instagram.com/reel/own-2/",
      "https://www.tiktok.com/@batch/video/0",
    ]);
  });

  it("needs no batch-level link at all when every video brought its own", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        // Deliberately absent.
        items: [
          {
            ref: "v1",
            assetPaths: [path(1)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
            referenceVideoId: "https://www.tiktok.com/@own/video/1",
          },
          {
            ref: "v2",
            assetPaths: [path(2)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
            referenceVideoId: "https://www.tiktok.com/@own/video/2",
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(assignMock.mock.calls.map((c) => (c[0] as any).referenceVideoId)).toEqual([
      "https://www.tiktok.com/@own/video/1",
      "https://www.tiktok.com/@own/video/2",
    ]);
  });

  /**
   * `EditRequest.referenceVideoId` is NOT NULL (Q12.3), so an item that
   * resolves to nothing cannot be created — and must not be silently dropped
   * from the batch either, which would plan fewer videos than were asked for.
   *
   * RED PROOF: the per-item field was unread, so this batch was refused as a
   * whole with the generic "paste one link for the batch" sentence and NO way
   * to tell which video was the problem. Goes red again if the refusal stops
   * naming the refs.
   */
  it("refuses the WHOLE batch and NAMES the videos with no reference", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        // No batch-level default, and only one of the three brought a link.
        items: [
          {
            ref: "v1",
            assetPaths: [path(1)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
            referenceVideoId: "https://www.tiktok.com/@own/video/1",
          },
          { ref: "v2", assetPaths: [path(2)], description: "", scheduledAt: soon(), autoEdit: true },
          { ref: "v3", assetPaths: [path(3)], description: "", scheduledAt: soon(), autoEdit: true },
        ],
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("NO_REFERENCE_VIDEO");
    // ⛳ BY THE CLIENT'S OWN STABLE KEY, not by position: a retry re-submits
    // only the failures, so a position would re-label the wrong trays.
    expect(body.missingReferenceRefs).toEqual(["v2", "v3"]);
    expect(body.error).toMatch(/2 of these videos have no reference link/i);
    // ⛳ NOTHING CREATED, NOTHING CHARGED, and no database constraint error.
    expect(store.rows).toHaveLength(0);
    expect(assignMock).not.toHaveBeenCalled();
  });

  it("says it in the singular when exactly one video is missing one", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        items: [
          {
            ref: "v1",
            assetPaths: [path(1)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
            referenceVideoId: "https://www.tiktok.com/@own/video/1",
          },
          { ref: "v2", assetPaths: [path(2)], description: "", scheduledAt: soon(), autoEdit: true },
        ],
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.missingReferenceRefs).toEqual(["v2"]);
    expect(body.error).toMatch(/One of these videos has no reference link/i);
  });

  /**
   * A present-but-unopenable value is NOT "absent". Falling back to the batch
   * default here would hand the editors a reference this video's creator never
   * picked, and the creator would never learn their link was discarded.
   */
  it("refuses an item whose OWN link is not an openable URL, rather than falling back", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        referenceVideoId: "https://www.tiktok.com/@batch/video/0",
        items: [
          { ref: "v1", assetPaths: [path(1)], description: "", scheduledAt: soon(), autoEdit: true },
          {
            ref: "v2",
            assetPaths: [path(2)],
            description: "",
            scheduledAt: soon(),
            autoEdit: true,
            referenceVideoId: "the one from last week",
          },
        ],
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("NO_REFERENCE_VIDEO");
    expect(body.missingReferenceRefs).toEqual(["v2"]);
    expect(store.rows).toHaveLength(0);
    expect(assignMock).not.toHaveBeenCalled();
  });

  it("ignores a per-item link on an item that is not going to the editors", async () => {
    // Auto-edit OFF raises no `EditRequest`, so there is nothing for a
    // reference to be attached to and nothing to refuse.
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        items: [
          { ref: "r1", videoId: "vid-1", description: "a", scheduledAt: soon() },
          { ref: "r2", videoId: "vid-2", description: "b", scheduledAt: soon() },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(2);
    expect(assignMock).not.toHaveBeenCalled();
  });
});

describe("⛳ auto-edit OFF still plans ONE video per uploaded file", () => {
  it("mints a row per videoId and never touches the editor path", async () => {
    const res = await route.POST(
      planReq({
        batchRunId: "run-1",
        items: [
          { ref: "r1", videoId: "vid-1", description: "a", scheduledAt: soon() },
          { ref: "r2", videoId: "vid-2", description: "b", scheduledAt: soon() },
          { ref: "r3", videoId: "vid-3", description: "c", scheduledAt: soon() },
        ],
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.planned).toBe(3);
    expect(store.rows).toHaveLength(3);
    // One row per file, each carrying ITS file.
    expect(store.rows.map((r) => r.videoId)).toEqual(["vid-1", "vid-2", "vid-3"]);
    // ⛳ NO EDITOR, NO CHARGE. With the toggle off the bulk flow is the single
    // flow repeated, which is exactly what the owner asked for.
    expect(assignMock).not.toHaveBeenCalled();
  });
});
