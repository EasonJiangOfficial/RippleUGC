/**
 * UNKNOWN_COMMIT — "the request may have committed and we do not know".
 *
 * ═══ THE DEFECT ═══════════════════════════════════════════════════════════
 * Codex (gpt-5.6-sol, 2026-08, HIGH, confirmed in BOTH bulk flows): a failure
 * on the RESPONSE path after `POST /api/posts` (or `POST /api/posts/batch-plan`)
 * had already committed was labelled `ROW_FAILED` — a code that ASSERTS nothing
 * was created. The retry then minted a second `ScheduledPost`, and because
 * `scheduledPostChargeKey` is derived from the new row's id, a second debit with
 * it. On the plan side an `autoEdit` item also raised a second 4-credit
 * `EditRequest`.
 *
 * Two things had to change and both are pinned here:
 *
 *   1. THE CLASSIFICATION. A post-commit unknown is `UNKNOWN_COMMIT`, in the
 *      TYPE — not a comment on a `ROW_FAILED`. A pre-commit refusal (the server
 *      answered and created nothing) keeps `ROW_FAILED` and keeps retrying
 *      freely.
 *   2. THE IDENTITY. Every attempt sends the same `(batchRunId, ref)`, so the
 *      route can recognise the replay. Regenerating it per attempt is the bug.
 */
import { describe, it, expect, vi } from "vitest";

import {
  runBatchPost,
  type BatchPostRunItem,
  type BatchPostTargets,
} from "@/lib/planner/batch-post-run";
import { runBatchPlan, type BatchRunItem } from "@/lib/planner/batch-plan-run";
import type { BatchRunDeps } from "@/lib/planner/batch-plan-run";
import {
  RETRYABLE_FAILURE_CODES,
  newBatchRunId,
  type BatchOutcome,
} from "@/lib/planner/batch-plan";

// ─── Harness ────────────────────────────────────────────────────────────────

const TARGETS: BatchPostTargets = { accountIds: ["acc-1"], premiumRail: false };

function postItem(n: number, over: Partial<BatchPostRunItem> = {}): BatchPostRunItem {
  return {
    ref: `r${n}`,
    source: "upload",
    filename: `clip-${n}.mp4`,
    file: { name: `clip-${n}.mp4` } as unknown as File,
    description: `caption ${n}`,
    scheduledAt: new Date(Date.UTC(2026, 8, 1, 9 + n)).toISOString(),
    ...over,
  };
}

function planItem(n: number, over: Partial<BatchRunItem> = {}): BatchRunItem {
  return {
    ref: `r${n}`,
    source: "upload",
    filename: `clip-${n}.mp4`,
    file: { name: `clip-${n}.mp4` } as unknown as File,
    description: `caption ${n}`,
    scheduledAt: new Date(Date.UTC(2026, 8, 1, 9 + n)).toISOString(),
    premiumRail: false,
    ...over,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function deps(postFetch: typeof fetch): BatchRunDeps {
  let n = 0;
  return {
    uploadVideo: vi.fn(async () => ({ videoId: `vid-${(n += 1)}` })),
    isCancelled: () => false,
    fetch: postFetch,
  };
}

function codeOf(outcomes: readonly BatchOutcome[], ref: string): string {
  const o = outcomes.find((x) => x.ref === ref);
  if (!o) throw new Error(`no outcome for ${ref}`);
  return o.status === "failed" ? o.code : `planned:${o.postId}`;
}

/** Bodies of every request to `url`, in order. */
function bodiesTo(f: typeof fetch, url: string): Record<string, unknown>[] {
  return (f as unknown as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]) === url)
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)));
}

// ═══════════════════════════════════════════════════════════════════════════
// BATCH POST
// ═══════════════════════════════════════════════════════════════════════════

describe("batch POST — a response-path failure is UNKNOWN_COMMIT, not ROW_FAILED", () => {
  it("⛳ a network throw after the request went out reports UNKNOWN_COMMIT", async () => {
    // The route may already have inserted the row and taken the credit. Calling
    // that `ROW_FAILED` is a false claim that nothing exists.
    const f = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) === "/api/posts") throw new TypeError("Failed to fetch");
      return jsonResponse(200, {});
    }) as unknown as typeof fetch;

    const { outcomes } = await runBatchPost({
      batchRunId: "run-1",
      items: [postItem(1)],
      targets: TARGETS,
      deps: deps(f),
    });

    expect(codeOf(outcomes, "r1")).toBe("UNKNOWN_COMMIT");
  });

  it("⛳ a 2xx whose body carries no id reports UNKNOWN_COMMIT, and is retryable", async () => {
    // It used to be `REFUSED` — permanently un-retryable — which stranded the
    // creator with a post they could not confirm and could not finish.
    const f = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === "/api/posts"
        ? jsonResponse(201, {})
        : jsonResponse(200, {}),
    ) as unknown as typeof fetch;

    const { outcomes, retryItems } = await runBatchPost({
      batchRunId: "run-1",
      items: [postItem(1)],
      targets: TARGETS,
      deps: deps(f),
    });

    expect(codeOf(outcomes, "r1")).toBe("UNKNOWN_COMMIT");
    expect(retryItems.map((i) => i.ref)).toEqual(["r1"]);
  });

  it("a PRE-COMMIT refusal keeps its own code and stays freely retryable (429)", async () => {
    // The whole point of the distinction: the route answered, nothing was
    // created, and the creator must be able to retry without any of this
    // machinery getting in the way.
    const f = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === "/api/posts"
        ? jsonResponse(429, { error: "Too many requests. Please slow down." })
        : jsonResponse(200, {}),
    ) as unknown as typeof fetch;

    const { outcomes } = await runBatchPost({
      batchRunId: "run-1",
      items: [postItem(1)],
      targets: TARGETS,
      deps: deps(f),
    });

    expect(codeOf(outcomes, "r1")).toBe("RATE_LIMITED");
    expect(RETRYABLE_FAILURE_CODES.has("RATE_LIMITED")).toBe(true);
  });

  it("a rule the server APPLIED is still REFUSED, not retryable", async () => {
    // A 402/403/400 created nothing and will re-fail identically. Nothing about
    // this fix may loosen that.
    const f = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === "/api/posts"
        ? jsonResponse(402, { error: "Not enough credits." })
        : jsonResponse(200, {}),
    ) as unknown as typeof fetch;

    const { outcomes, retryItems } = await runBatchPost({
      batchRunId: "run-1",
      items: [postItem(1)],
      targets: TARGETS,
      deps: deps(f),
    });

    expect(codeOf(outcomes, "r1")).toBe("REFUSED");
    expect(retryItems).toHaveLength(0);
  });
});

describe("batch POST — the logical operation id reaches the route, unchanged", () => {
  it("⛳ every item carries batchRunId + its ref", async () => {
    const f = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === "/api/posts"
        ? jsonResponse(201, { id: "post-1" })
        : jsonResponse(200, {}),
    ) as unknown as typeof fetch;

    await runBatchPost({
      batchRunId: "run-abc",
      items: [postItem(1), postItem(2)],
      targets: TARGETS,
      deps: deps(f),
    });

    const bodies = bodiesTo(f, "/api/posts");
    expect(bodies.map((b) => [b.batchRunId, b.batchItemRef])).toEqual([
      ["run-abc", "r1"],
      ["run-abc", "r2"],
    ]);
  });

  it("⛳ THE RETRY SENDS THE SAME PAIR — regenerating it is the double charge", async () => {
    // Attempt 1 dies on the response path; attempt 2 replays the SAME item. If
    // the pair differed, the route could not tell the second request from a
    // genuine second video, and would schedule and charge it again.
    let attempt = 0;
    const f = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) !== "/api/posts") return jsonResponse(200, {});
      attempt += 1;
      if (attempt === 1) throw new TypeError("Failed to fetch");
      return jsonResponse(200, { id: "post-1", idempotentReplay: true });
    }) as unknown as typeof fetch;

    const d = deps(f);
    const { retryItems } = await runBatchPost({
      batchRunId: "run-abc",
      items: [postItem(1)],
      targets: TARGETS,
      deps: d,
    });
    const { outcomes } = await runBatchPost({
      batchRunId: "run-abc",
      items: retryItems,
      targets: TARGETS,
      deps: d,
    });

    const bodies = bodiesTo(f, "/api/posts");
    expect(bodies).toHaveLength(2);
    expect(bodies[1].batchRunId).toBe(bodies[0].batchRunId);
    expect(bodies[1].batchItemRef).toBe(bodies[0].batchItemRef);
    // And the replay's answer is reported as the original post, not a failure.
    expect(codeOf(outcomes, "r1")).toBe("planned:post-1");
  });

  it("a NEW run gets a NEW id — a creator staging the same files again wants new posts", () => {
    expect(newBatchRunId()).not.toBe(newBatchRunId());
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// BATCH PLAN
// ═══════════════════════════════════════════════════════════════════════════

describe("batch PLAN — the same distinction, on the one-request flow", () => {
  const planDeps = (planFetch: typeof fetch) => deps(planFetch);

  it("⛳ a throw on the plan request reports UNKNOWN_COMMIT for every item", async () => {
    // Codex: "If the batch-plan route commits but its response is lost,
    // aborted, or lacks outcomes, every item becomes retryable ROW_FAILED.
    // Replaying the same payload creates new planner rows."
    const f = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) === "/api/posts/batch-plan") throw new TypeError("network");
      return jsonResponse(200, {});
    }) as unknown as typeof fetch;

    const { outcomes } = await runBatchPlan({
      batchRunId: "run-1",
      items: [planItem(1), planItem(2)],
      deps: planDeps(f),
    });

    expect(codeOf(outcomes, "r1")).toBe("UNKNOWN_COMMIT");
    expect(codeOf(outcomes, "r2")).toBe("UNKNOWN_COMMIT");
  });

  it("⛳ a 200 that LACKS `outcomes` is UNKNOWN_COMMIT — the rows may exist", async () => {
    const f = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === "/api/posts/batch-plan"
        ? jsonResponse(200, { planned: 1 })
        : jsonResponse(200, {}),
    ) as unknown as typeof fetch;

    const { outcomes } = await runBatchPlan({
      batchRunId: "run-1",
      items: [planItem(1)],
      deps: planDeps(f),
    });

    expect(codeOf(outcomes, "r1")).toBe("UNKNOWN_COMMIT");
  });

  it("⛳ an item the server did not report on is UNKNOWN_COMMIT", async () => {
    const f = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === "/api/posts/batch-plan"
        ? jsonResponse(200, {
            outcomes: [{ ref: "r1", status: "planned", postId: "row-1" }],
          })
        : jsonResponse(200, {}),
    ) as unknown as typeof fetch;

    const { outcomes } = await runBatchPlan({
      batchRunId: "run-1",
      items: [planItem(1), planItem(2)],
      deps: planDeps(f),
    });

    expect(codeOf(outcomes, "r2")).toBe("UNKNOWN_COMMIT");
  });

  it("a SERVER-ANSWERED refusal is still ROW_FAILED — nothing was committed", async () => {
    // The route's whole-batch refusals (402 premium, 403 editor gate, 429, 400)
    // all return before the first insert. This is the case where "nothing
    // exists" is a true statement, and it must keep saying so.
    const f = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === "/api/posts/batch-plan"
        ? jsonResponse(402, { error: "You need 12 more credits." })
        : jsonResponse(200, {}),
    ) as unknown as typeof fetch;

    const { outcomes } = await runBatchPlan({
      batchRunId: "run-1",
      items: [planItem(1)],
      deps: planDeps(f),
    });

    expect(codeOf(outcomes, "r1")).toBe("ROW_FAILED");
    // And the server's own sentence survives — it is the only actionable text.
    const o = outcomes[0];
    expect(o.status === "failed" && o.message).toBe("You need 12 more credits.");
  });

  it("⛳ the run's id reaches the route so a replay can be recognised", async () => {
    const f = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === "/api/posts/batch-plan"
        ? jsonResponse(200, { outcomes: [] })
        : jsonResponse(200, {}),
    ) as unknown as typeof fetch;

    await runBatchPlan({
      batchRunId: "run-xyz",
      items: [planItem(1)],
      deps: planDeps(f),
    });

    expect(bodiesTo(f, "/api/posts/batch-plan")[0].batchRunId).toBe("run-xyz");
  });
});
