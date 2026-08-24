/**
 * The client-side run: PARTIAL FAILURE IS THE NORMAL CASE IN PHASE 1, and the
 * request may commit without us hearing about it in PHASE 2.
 *
 * The pins that matter:
 *   - every submitted item appears in `outcomes`, always;
 *   - an item that failed to source is NEVER sent to the plan call;
 *   - a whole-batch REFUSAL (the server answered) is ROW_FAILED;
 *   - a LOST RESPONSE is UNKNOWN_COMMIT, never ROW_FAILED;
 *   - a retry carries the resolved videoId forward and re-sends the SAME
 *     batchRunId, so nothing is re-uploaded and nothing is duplicated.
 */
import { describe, it, expect, vi } from "vitest";
import {
  runBatchPlan,
  type BatchRunDeps,
  type BatchRunItem,
} from "@/lib/planner/batch-plan-run";

function item(ref: string, over: Partial<BatchRunItem> = {}): BatchRunItem {
  return {
    ref,
    source: "upload",
    filename: `${ref}.mp4`,
    description: "",
    scheduledAt: "2026-09-01T09:00:00.000Z",
    file: new File(["x"], `${ref}.mp4`),
    ...over,
  };
}

function deps(over: Partial<BatchRunDeps> = {}): BatchRunDeps {
  return {
    uploadVideo: vi.fn(async (f: File) => ({ videoId: `v-${f.name}` })),
    fetch: vi.fn(async () =>
      Response.json({ outcomes: [] }, { status: 201 }),
    ) as unknown as typeof fetch,
    isCancelled: () => false,
    ...over,
  };
}

/** A route stub that plans everything it is sent. */
function planningFetch(seen: { body?: Record<string, unknown> }) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      items: { ref: string }[];
    } & Record<string, unknown>;
    seen.body = body;
    return Response.json(
      {
        outcomes: body.items.map((i) => ({
          ref: i.ref,
          status: "planned",
          postId: `post-${i.ref}`,
        })),
      },
      { status: 201 },
    );
  }) as unknown as typeof fetch;
}

describe("runBatchPlan — every item is accounted for", () => {
  it("plans a clean batch of 50 and reports 50 outcomes", async () => {
    const seen: { body?: Record<string, unknown> } = {};
    const all = Array.from({ length: 50 }, (_, i) => item(`r${i}`));
    const res = await runBatchPlan({
      items: all,
      batchRunId: "run-1",
      deps: deps({ fetch: planningFetch(seen) }),
    });
    expect(res.outcomes).toHaveLength(50);
    expect(res.outcomes.every((o) => o.status === "planned")).toBe(true);
    expect(res.retryItems).toHaveLength(0);
    expect(seen.body?.batchRunId).toBe("run-1");
  });

  it("⛳ an item that failed to SOURCE is never sent to the plan call", async () => {
    // Submitting it would plan an EMPTY row in place of the video the creator
    // chose — "50 planned" containing 49 videos and one blank.
    const seen: { body?: Record<string, unknown> } = {};
    const res = await runBatchPlan({
      items: [item("good"), item("bad")],
      batchRunId: "run-1",
      deps: deps({
        fetch: planningFetch(seen),
        uploadVideo: vi.fn(async (f: File) => {
          if (f.name.startsWith("bad")) throw new Error("disk full");
          return { videoId: `v-${f.name}` };
        }),
      }),
    });
    expect((seen.body?.items as { ref: string }[]).map((i) => i.ref)).toEqual([
      "good",
    ]);
    expect(res.outcomes).toHaveLength(2);
    const bad = res.outcomes.find((o) => o.ref === "bad");
    expect(bad?.status).toBe("failed");
    expect(bad?.status === "failed" && bad.code).toBe("UPLOAD_FAILED");
    expect(bad?.status === "failed" && bad.message).toBe("disk full");
    // The retry re-runs only the failure, and it still has its File.
    expect(res.retryItems.map((i) => i.ref)).toEqual(["bad"]);
  });

  it("a Drive 429 gets its own code and is retryable", async () => {
    const res = await runBatchPlan({
      items: [item("d", { source: "drive", driveFileId: "gd-1", file: undefined })],
      batchRunId: "run-1",
      deps: deps({
        fetch: vi.fn(async () =>
          Response.json({ error: "slow down" }, { status: 429 }),
        ) as unknown as typeof fetch,
      }),
    });
    const only = res.outcomes[0];
    expect(only.status === "failed" && only.code).toBe("RATE_LIMITED");
    expect(only.status === "failed" && only.message).toBe("slow down");
    expect(res.retryItems).toHaveLength(1);
  });
});

describe("runBatchPlan — a half-batch is impossible, and we say which case it was", () => {
  it("⛳ a whole-batch REFUSAL is ROW_FAILED, carrying the server's own sentence", async () => {
    // The route's refusals all return BEFORE the transaction opens, so nothing
    // was created and a plain retry is correct.
    const res = await runBatchPlan({
      items: [item("a"), item("b")],
      batchRunId: "run-1",
      deps: deps({
        fetch: vi.fn(async (url: string) =>
          String(url).includes("batch-plan")
            ? Response.json(
                { error: "You can post 1 more video today and this batch has 2." },
                { status: 409 },
              )
            : Response.json({}, { status: 200 }),
        ) as unknown as typeof fetch,
      }),
    });
    // ⛳ REFUSED AS ONE THING: BOTH items carry the SAME single sentence.
    expect(res.outcomes).toHaveLength(2);
    for (const o of res.outcomes) {
      expect(o.status).toBe("failed");
      expect(o.status === "failed" && o.code).toBe("ROW_FAILED");
      expect(o.status === "failed" && o.message).toContain("1 more video today");
    }
  });

  it("⛳ a LOST RESPONSE is UNKNOWN_COMMIT, never ROW_FAILED", async () => {
    // The rows may well exist. Calling this ROW_FAILED is what let V2's retry
    // mint a second planner row for the same clip.
    const res = await runBatchPlan({
      items: [item("a")],
      batchRunId: "run-1",
      deps: deps({
        fetch: vi.fn(async (url: string) => {
          if (String(url).includes("batch-plan")) throw new Error("socket hang up");
          return Response.json({}, { status: 200 });
        }) as unknown as typeof fetch,
      }),
    });
    const only = res.outcomes[0];
    expect(only.status === "failed" && only.code).toBe("UNKNOWN_COMMIT");
    // Retryable, and the message promises what the BatchOperation claim delivers.
    expect(only.status === "failed" && only.message).toContain(
      "won't create a second copy",
    );
    expect(res.retryItems).toHaveLength(1);
  });

  it("a 2xx that says nothing about an item is UNKNOWN_COMMIT for that item", async () => {
    const res = await runBatchPlan({
      items: [item("a"), item("b")],
      batchRunId: "run-1",
      deps: deps({
        fetch: vi.fn(async () =>
          Response.json(
            { outcomes: [{ ref: "a", status: "planned", postId: "p-a" }] },
            { status: 201 },
          ),
        ) as unknown as typeof fetch,
      }),
    });
    expect(res.outcomes).toHaveLength(2);
    const b = res.outcomes.find((o) => o.ref === "b");
    expect(b?.status === "failed" && b.code).toBe("UNKNOWN_COMMIT");
  });

  it("matches outcomes by REF, never by index", async () => {
    const res = await runBatchPlan({
      items: [item("a"), item("b")],
      batchRunId: "run-1",
      deps: deps({
        fetch: vi.fn(async () =>
          Response.json(
            {
              // Deliberately reversed relative to the submitted order.
              outcomes: [
                { ref: "b", status: "planned", postId: "p-b" },
                { ref: "a", status: "planned", postId: "p-a" },
              ],
            },
            { status: 201 },
          ),
        ) as unknown as typeof fetch,
      }),
    });
    expect(res.outcomes.find((o) => o.ref === "a")).toMatchObject({
      postId: "p-a",
    });
    expect(res.outcomes.find((o) => o.ref === "b")).toMatchObject({
      postId: "p-b",
    });
  });
});

describe("runBatchPlan — the retry", () => {
  it("⛳ carries the resolved videoId forward so nothing is re-uploaded", async () => {
    const upload = vi.fn(async (f: File) => ({ videoId: `v-${f.name}` }));
    const first = await runBatchPlan({
      items: [item("a")],
      batchRunId: "run-1",
      deps: deps({
        uploadVideo: upload,
        fetch: vi.fn(async (url: string) => {
          if (String(url).includes("batch-plan")) throw new Error("dropped");
          return Response.json({}, { status: 200 });
        }) as unknown as typeof fetch,
      }),
    });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(first.retryItems[0].videoId).toBe("v-a.mp4");

    // The retry re-sends the SAME batchRunId — that is what the route reads as
    // a replay. Regenerating it is the bug, not the fix.
    const seen: { body?: Record<string, unknown> } = {};
    const second = await runBatchPlan({
      items: first.retryItems,
      batchRunId: "run-1",
      deps: deps({ uploadVideo: upload, fetch: planningFetch(seen) }),
    });
    expect(upload).toHaveBeenCalledTimes(1); // NOT re-uploaded.
    expect(seen.body?.batchRunId).toBe("run-1");
    expect((seen.body?.items as { videoId: string }[])[0].videoId).toBe(
      "v-a.mp4",
    );
    expect(second.outcomes[0].status).toBe("planned");
  });

  it("an abort mid-batch reports every remaining item as CANCELLED, not lost", async () => {
    const controller = new AbortController();
    controller.abort();
    const res = await runBatchPlan({
      items: [item("a"), item("b")],
      batchRunId: "run-1",
      deps: deps(),
      signal: controller.signal,
    });
    expect(res.outcomes).toHaveLength(2);
    expect(
      res.outcomes.every((o) => o.status === "failed" && o.code === "CANCELLED"),
    ).toBe(true);
    // The creator chose it, so a retry button must not offer to undo them.
    expect(res.retryItems).toHaveLength(0);
  });

  it("⛳ an explicit 'No UGC Deal' reaches the wire as a literal null", async () => {
    const seen: { body?: Record<string, unknown> } = {};
    await runBatchPlan({
      items: [item("a", { campaignId: null }), item("b")],
      batchRunId: "run-1",
      campaignId: "brand-camp",
      deps: deps({ fetch: planningFetch(seen) }),
    });
    const sent = seen.body?.items as Record<string, unknown>[];
    expect(sent[0]).toHaveProperty("campaignId", null);
    // The row that never chose sends NO key at all, so it follows the batch.
    expect(sent[1]).not.toHaveProperty("campaignId");
  });
});
