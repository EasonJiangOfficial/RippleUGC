/**
 * The run. Partial failure is the NORMAL case here, so most of this file is
 * about what survives one group going wrong.
 */
import { describe, expect, it, vi } from "vitest";
import {
  RETRYABLE_SEND_CODES,
  batchSummaryLine,
  dayCapMessage,
  planDayCap,
  retryGroups,
  retryableRefs,
  runBatchSend,
  summarizeBatch,
  type BatchOutcome,
  type BatchSendDeps,
  type BatchSendGroup,
} from "@/lib/editing/batch-send";

// ───────────────────────────────────────────────────────────────────────────
// Harness
// ───────────────────────────────────────────────────────────────────────────

function clip(name: string): File {
  return new File(["x"], name, { type: "video/mp4" });
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Harness {
  readonly deps: BatchSendDeps;
  /** Every request, in order: `"POST /api/posts/draft"` etc. */
  readonly calls: string[];
  /** postId -> the filenames uploaded onto it, in order. */
  readonly uploads: Map<string, string[]>;
  /** The parsed body of every PATCH, in order. */
  readonly patches: Record<string, unknown>[];
}

/**
 * @param overrides `POST /api/posts/draft` and `PATCH /api/posts/{id}` answers,
 *                  keyed by the 1-based draft number / by post id.
 */
function harness(
  overrides: {
    draft?: (n: number) => Response;
    patch?: (postId: string) => Response;
    upload?: (postId: string, file: File) => Promise<void>;
  } = {},
): Harness {
  const calls: string[] = [];
  const uploads = new Map<string, string[]>();
  const patches: Record<string, unknown>[] = [];
  let drafts = 0;

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url === "/api/posts/draft") {
      drafts += 1;
      return overrides.draft?.(drafts) ?? jsonRes({ id: `post-${drafts}` }, 201);
    }
    const postId = url.replace("/api/posts/", "");
    patches.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return overrides.patch?.(postId) ?? jsonRes({ creativePhase: "EDITING" });
  }) as unknown as typeof fetch;

  return {
    calls,
    uploads,
    patches,
    deps: {
      fetch: fetchImpl,
      uploadFile: async (postId, file, onProgress) => {
        await overrides.upload?.(postId, file);
        uploads.set(postId, [...(uploads.get(postId) ?? []), file.name]);
        onProgress(100);
      },
      isCancelled: (err) => (err as { name?: string })?.name === "UploadCancelledError",
    },
  };
}

const groupsOf = (spec: Record<string, string[]>): BatchSendGroup[] =>
  Object.entries(spec).map(([ref, names]) => ({ ref, files: names.map(clip) }));

// ───────────────────────────────────────────────────────────────────────────

describe("planDayCap", () => {
  it("allocates the first `remaining` groups in order and defers the rest", () => {
    expect(planDayCap(12, 5)).toBe(5);
    expect(planDayCap(3, 10)).toBe(3);
  });

  it("treats a null limit as unlimited (ADMIN's Infinity serialises to null)", () => {
    expect(planDayCap(12, null)).toBe(12);
    expect(planDayCap(12, undefined)).toBe(12);
    expect(planDayCap(12, Number.POSITIVE_INFINITY)).toBe(12);
  });

  it("defers everything when already over cap", () => {
    expect(planDayCap(4, 0)).toBe(0);
    expect(planDayCap(4, -3)).toBe(0);
  });
});

describe("runBatchSend — the grouping reaches the editor", () => {
  it("puts group 1's two clips on post 1 and group 2's single clip on post 2, never a shared pool", async () => {
    const h = harness();
    const outcomes = await runBatchSend({
      groups: groupsOf({ "video-1": ["a.mp4", "b.mp4"], "video-2": ["c.mp4"] }),
      editorUserId: "editor-9",
      deps: h.deps,
    });

    expect(outcomes).toEqual([
      { ref: "video-1", ok: true, postId: "post-1" },
      { ref: "video-2", ok: true, postId: "post-2" },
    ]);
    expect(h.uploads.get("post-1")).toEqual(["a.mp4", "b.mp4"]);
    expect(h.uploads.get("post-2")).toEqual(["c.mp4"]);
  });

  it("names the chosen editor on every hand-off, and omits the key when none was picked", async () => {
    const picked = harness();
    await runBatchSend({
      groups: groupsOf({ "video-1": ["a.mp4"] }),
      editorUserId: "editor-9",
      campaignId: "camp-1",
      deps: picked.deps,
    });
    expect(picked.patches[0]).toEqual({
      footageAction: "HAND_OFF",
      handOffEditorUserId: "editor-9",
    });

    const unpicked = harness();
    await runBatchSend({
      groups: groupsOf({ "video-1": ["a.mp4"] }),
      deps: unpicked.deps,
    });
    expect(unpicked.patches[0]).toEqual({ footageAction: "HAND_OFF" });
  });

  it("is sequential — never Promise.all", async () => {
    const order: string[] = [];
    const h = harness({
      upload: async (postId, file) => {
        order.push(`start ${postId}/${file.name}`);
        await new Promise((r) => setTimeout(r, 0));
        order.push(`end ${postId}/${file.name}`);
      },
    });
    await runBatchSend({
      groups: groupsOf({ "video-1": ["a.mp4"], "video-2": ["b.mp4"] }),
      deps: h.deps,
    });
    expect(order).toEqual([
      "start post-1/a.mp4",
      "end post-1/a.mp4",
      "start post-2/b.mp4",
      "end post-2/b.mp4",
    ]);
  });
});

describe("runBatchSend — the day cap", () => {
  it("creates exactly 5 drafts for 12 groups with 5 left, and defers 7", async () => {
    const h = harness();
    const groups = groupsOf(
      Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [`video-${i + 1}`, [`f${i}.mp4`]]),
      ),
    );

    const outcomes = await runBatchSend({
      groups,
      remaining: 5,
      dayLimit: 40,
      deps: h.deps,
    });

    expect(h.calls.filter((c) => c === "POST /api/posts/draft")).toHaveLength(5);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(5);
    const deferred = outcomes.filter((o) => !o.ok && o.code === "DAY_CAP_REACHED");
    expect(deferred).toHaveLength(7);
    // In order: the FIRST five went, the LAST seven did not.
    expect(deferred.map((o) => o.ref)).toEqual(
      Array.from({ length: 7 }, (_, i) => `video-${i + 6}`),
    );
    expect(deferred[0]!.ok).toBe(false);
    if (!deferred[0]!.ok) expect(deferred[0]!.message).toBe(dayCapMessage(40));
    // Nothing was uploaded for a deferred group.
    expect(h.uploads.size).toBe(5);
  });

  it("never offers a retry for a deferred group", async () => {
    const h = harness();
    const outcomes = await runBatchSend({
      groups: groupsOf({ "video-1": ["a.mp4"], "video-2": ["b.mp4"] }),
      remaining: 1,
      deps: h.deps,
    });
    expect(retryableRefs(outcomes)).toEqual([]);
  });
});

describe("runBatchSend — partial failure", () => {
  it("does not abort the remaining groups when one hand-off 403s", async () => {
    const h = harness({
      patch: (postId) =>
        postId === "post-2"
          ? jsonRes({ error: "That editor is not assigned to you." }, 403)
          : jsonRes({ creativePhase: "EDITING" }),
    });

    const outcomes = await runBatchSend({
      groups: groupsOf({
        "video-1": ["a.mp4"],
        "video-2": ["b.mp4"],
        "video-3": ["c.mp4"],
        "video-4": ["d.mp4"],
      }),
      editorUserId: "editor-9",
      deps: h.deps,
    });

    expect(outcomes).toHaveLength(4);
    expect(outcomes.map((o) => o.ok)).toEqual([true, false, true, true]);
    const failed = outcomes[1]!;
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      // A rule the server applied — retrying re-fails identically.
      expect(failed.code).toBe("REFUSED");
      expect(failed.message).toBe("That editor is not assigned to you.");
      expect(RETRYABLE_SEND_CODES.has(failed.code)).toBe(false);
    }
    // Groups 3 and 4 still got their own posts.
    expect(h.uploads.get("post-3")).toEqual(["c.mp4"]);
    expect(h.uploads.get("post-4")).toEqual(["d.mp4"]);
  });

  it("accounts for EVERY group, always", async () => {
    const h = harness({
      draft: (n) => (n === 2 ? jsonRes({ error: "boom" }, 500) : jsonRes({ id: `post-${n}` }, 201)),
      upload: async (postId) => {
        if (postId === "post-3") throw new Error("connection reset");
      },
    });
    const groups = groupsOf({
      "video-1": ["a.mp4"],
      "video-2": ["b.mp4"],
      "video-3": ["c.mp4"],
      "video-4": ["d.mp4"],
    });

    const outcomes = await runBatchSend({ groups, remaining: 3, deps: h.deps });

    expect(outcomes.map((o) => o.ref)).toEqual(groups.map((g) => g.ref));
    expect(summarizeBatch(outcomes)).toEqual({
      total: 4,
      sent: 1,
      failed: 3,
      retryable: 2,
      deferred: 1,
    });
  });

  it("classifies an oversized clip as a rule, not a transient failure", async () => {
    const refused = Object.assign(new Error("Each video file must be under 500 MB."), {
      status: 413,
    });
    const h = harness({ upload: async () => { throw refused; } });

    const outcomes = await runBatchSend({
      groups: groupsOf({ "video-1": ["huge.mp4"] }),
      deps: h.deps,
    });

    const o = outcomes[0]!;
    expect(o.ok).toBe(false);
    if (!o.ok) {
      expect(o.code).toBe("REFUSED");
      // No post carried forward: nothing usable landed.
      expect(o.postId).toBeUndefined();
    }
  });
});

describe("retry", () => {
  it("re-sends only the failed refs and does NOT re-upload a carried post", async () => {
    let patchCount = 0;
    const first = harness({
      patch: () => {
        patchCount += 1;
        // Group 2's hand-off falls over AFTER its clips are in storage.
        return patchCount === 2
          ? jsonRes({ error: "Internal server error" }, 500)
          : jsonRes({ creativePhase: "EDITING" });
      },
    });
    const groups = groupsOf({
      "video-1": ["a.mp4"],
      "video-2": ["b.mp4", "c.mp4"],
      "video-3": ["d.mp4"],
    });

    const outcomes = await runBatchSend({ groups, deps: first.deps });
    expect(first.uploads.get("post-2")).toEqual(["b.mp4", "c.mp4"]);
    expect(retryableRefs(outcomes)).toEqual(["video-2"]);

    const again = retryGroups(groups, outcomes);
    expect(again).toEqual([
      { ref: "video-2", files: groups[1]!.files, postId: "post-2" },
    ]);

    const second = harness();
    const retryOutcomes = await runBatchSend({ groups: again, deps: second.deps });

    expect(retryOutcomes).toEqual([{ ref: "video-2", ok: true, postId: "post-2" }]);
    // The whole point: no second draft, and not one byte re-sent.
    expect(second.calls).toEqual(["PATCH /api/posts/post-2"]);
    expect(second.uploads.size).toBe(0);
  });

  it("mints a fresh draft when the UPLOAD is what failed", async () => {
    const h = harness({ upload: async () => { throw new Error("connection reset"); } });
    const groups = groupsOf({ "video-1": ["a.mp4"] });

    const outcomes = await runBatchSend({ groups, deps: h.deps });
    const o = outcomes[0]!;
    expect(o.ok).toBe(false);
    if (!o.ok) expect(o.code).toBe("UPLOAD_FAILED");

    // No postId carried forward — re-uploading onto the half-filled post would
    // give the editor some clips twice.
    expect(retryGroups(groups, outcomes)).toEqual([
      { ref: "video-1", files: groups[0]!.files },
    ]);
  });

  it("never re-runs a success", () => {
    const outcomes: BatchOutcome[] = [
      { ref: "video-1", ok: true, postId: "post-1" },
      { ref: "video-2", ok: false, code: "SEND_FAILED", message: "x", postId: "post-2" },
      { ref: "video-3", ok: false, code: "CANCELLED", message: "Stopped." },
    ];
    expect(retryableRefs(outcomes)).toEqual(["video-2"]);
  });
});

describe("cancellation", () => {
  it("stops the remaining groups without pretending they failed", async () => {
    const controller = new AbortController();
    const h = harness({
      upload: async (postId) => {
        if (postId === "post-1") controller.abort();
      },
    });

    const outcomes = await runBatchSend({
      groups: groupsOf({ "video-1": ["a.mp4"], "video-2": ["b.mp4"] }),
      deps: h.deps,
      signal: controller.signal,
    });

    expect(outcomes[1]).toEqual({
      ref: "video-2",
      ok: false,
      code: "CANCELLED",
      message: "Stopped.",
    });
    expect(retryableRefs(outcomes)).toEqual([]);
  });
});

describe("progress", () => {
  it("reports a true 'group N of M'", async () => {
    const h = harness();
    const seen = vi.fn();
    await runBatchSend({
      groups: groupsOf({ "video-1": ["a.mp4"], "video-2": ["b.mp4"] }),
      deps: h.deps,
      onProgress: seen,
    });
    const sending = seen.mock.calls
      .map(([p]) => p as { ref: string; groupIndex: number; groupCount: number; phase: string })
      .filter((p) => p.phase === "sending");
    expect(sending).toEqual([
      { ref: "video-1", groupIndex: 1, groupCount: 2, phase: "sending", pct: undefined },
      { ref: "video-2", groupIndex: 2, groupCount: 2, phase: "sending", pct: undefined },
    ]);
  });
});

describe("batchSummaryLine", () => {
  it("says what happened, and calls out the deferred separately", () => {
    expect(batchSummaryLine(summarizeBatch([]))).toBe("Nothing to send.");
    expect(
      batchSummaryLine(summarizeBatch([{ ref: "a", ok: true, postId: "p1" }])),
    ).toBe("All 1 sent to your editor.");
    expect(
      batchSummaryLine(
        summarizeBatch([
          { ref: "a", ok: true, postId: "p1" },
          { ref: "b", ok: false, code: "SEND_FAILED", message: "x" },
          { ref: "c", ok: false, code: "DAY_CAP_REACHED", message: "y" },
        ]),
      ),
    ).toBe(
      "1 of 3 sent to your editor, 2 failed. 1 is waiting for tomorrow's post limit.",
    );
  });

  it("carries no em dashes into creator-facing copy", () => {
    const copy = [
      dayCapMessage(40),
      batchSummaryLine(summarizeBatch([{ ref: "a", ok: true, postId: "p" }])),
    ];
    for (const line of copy) expect(line).not.toMatch(/—/);
  });
});
