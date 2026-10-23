/**
 * THE BATCH OPERATION IDENTITY — the key, and the two flows' namespaces.
 *
 * This is the store the double-charge fix rests on (Codex HIGH, 2026-08): a
 * replayed batch item must be recognised by `(userId, batchRunId, ref)` and
 * answered with the ORIGINAL row, never a second one.
 *
 * What is pinned here is the part that is pure and cheap to get wrong — the KEY.
 * A key that collides across creators, or across the two flows, is worse than
 * no idempotency at all: it would hand a creator someone else's post id, or
 * answer a "schedule this video" replay with a targetless planner row and
 * silently swallow a post they asked for.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── An in-memory Redis, so the REAL store module is exercised ───────────────
// (its key building, its JSON round-trip and its fail-open behaviour), rather
// than a second reimplementation of it that could drift.
const kv = vi.hoisted(() => new Map<string, string>());
const failing = vi.hoisted(() => ({ current: false }));

vi.mock("@/lib/rate-limit", () => ({
  sharedRedis: () => ({
    get: async (k: string) => {
      if (failing.current) throw new Error("redis is down");
      return kv.get(k) ?? null;
    },
    set: async (k: string, v: string) => {
      if (failing.current) throw new Error("redis is down");
      kv.set(k, v);
      return "OK";
    },
  }),
}));

import {
  batchOperationKey,
  claimBatchOperation,
  readBatchOperation,
} from "@/lib/idempotency/batch-operations";

beforeEach(() => {
  kv.clear();
  failing.current = false;
});

describe("the key identifies ONE creator's ONE item in ONE flow", () => {
  it("⛳ the two flows do NOT share a namespace", () => {
    // The same creator, the same run, the same ref — and yet these are two
    // different operations, because one mints a scheduled post and the other a
    // targetless planner row. A shared namespace would let the plan flow's
    // claim answer the post flow's replay check.
    const post = batchOperationKey("batch-post", "u1", "run-1", "r1");
    const plan = batchOperationKey("batch-plan", "u1", "run-1", "r1");
    expect(post).not.toBe(plan);
  });

  it("⛳ a claim in one flow is invisible to the other", async () => {
    await claimBatchOperation(batchOperationKey("batch-plan", "u1", "run-1", "r1"), {
      postId: "planner-row-1",
    });

    const seenByPost = await readBatchOperation(
      batchOperationKey("batch-post", "u1", "run-1", "r1"),
    );
    expect(seenByPost).toBeNull();
  });

  it("is scoped to the user — one creator's claim never answers another's", async () => {
    await claimBatchOperation(batchOperationKey("batch-post", "u1", "run-1", "r1"), {
      postId: "post-1",
    });

    expect(
      await readBatchOperation(batchOperationKey("batch-post", "u2", "run-1", "r1")),
    ).toBeNull();
  });

  it("separates two runs of the same creator, and two refs within one run", async () => {
    await claimBatchOperation(batchOperationKey("batch-post", "u1", "run-1", "r1"), {
      postId: "post-1",
    });

    expect(
      await readBatchOperation(batchOperationKey("batch-post", "u1", "run-2", "r1")),
    ).toBeNull();
    expect(
      await readBatchOperation(batchOperationKey("batch-post", "u1", "run-1", "r2")),
    ).toBeNull();
  });

  it("returns the ORIGINAL ids on a replay, edit request included", async () => {
    const key = batchOperationKey("batch-plan", "u1", "run-1", "r1");
    await claimBatchOperation(key, { postId: "row-9", editRequestId: "er-9" });

    expect(await readBatchOperation(key)).toEqual({
      postId: "row-9",
      editRequestId: "er-9",
    });
  });
});

describe("a Redis outage degrades to today's behaviour, it does not break posting", () => {
  it("⛳ reads report 'no prior operation' rather than throwing", async () => {
    failing.current = true;
    // Fail CLOSED here would refuse to schedule any post while Redis is down —
    // trading a duplicate-charge risk for a total outage of the create path.
    await expect(
      readBatchOperation(batchOperationKey("batch-post", "u1", "run-1", "r1")),
    ).resolves.toBeNull();
  });

  it("claims swallow the failure — a create that already committed must still answer 201", async () => {
    failing.current = true;
    await expect(
      claimBatchOperation(batchOperationKey("batch-post", "u1", "run-1", "r1"), {
        postId: "post-1",
      }),
    ).resolves.toBeUndefined();
  });
});
