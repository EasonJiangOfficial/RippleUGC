/**
 * BATCH PLANNING — the RUN, and specifically what it does when part of it
 * fails.
 *
 * Owner's constraint, verbatim: *"Partial failure is the normal case at N=20.
 * Never lose the whole batch because file 13 failed. Report per-item outcome
 * and let them retry just the failures."* Every test here is one way that
 * sentence could be violated.
 */
import { describe, it, expect, vi } from "vitest";

import {
  driveShareLink,
  runBatchPlan as runBatchPlanRaw,
  type BatchRunArgs,
  type BatchRunDeps,
  type BatchRunItem,
} from "@/lib/planner/batch-plan-run";

/**
 * `batchRunId` is REQUIRED on main (it is the `BatchOperation` identity that
 * makes a retry a replay rather than a second row) and V2's panel did not mint
 * one, so V2's cases omit it. Supplying one default here keeps every case
 * below exercising the same runner main ships, without weakening the contract.
 */
const runBatchPlan = (args: Omit<BatchRunArgs, "batchRunId"> & { batchRunId?: string }) =>
  runBatchPlanRaw({ batchRunId: "run-test", ...args });
import type { BatchOutcome } from "@/lib/planner/batch-plan";

// ─── Harness ────────────────────────────────────────────────────────────────

function uploadItem(n: number, over: Partial<BatchRunItem> = {}): BatchRunItem {
  return {
    ref: `r${n}`,
    source: "upload",
    filename: `clip-${n}.mp4`,
    file: { name: `clip-${n}.mp4` } as unknown as File,
    description: "",
    scheduledAt: new Date(Date.UTC(2026, 8, 1, 9 + n)).toISOString(),
    premiumRail: false,
    ...over,
  };
}

function driveItem(n: number, over: Partial<BatchRunItem> = {}): BatchRunItem {
  return {
    ref: `d${n}`,
    source: "drive",
    filename: `drive-${n}.mp4`,
    driveFileId: `fileid${n}0000000`,
    description: "",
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

/**
 * A `deps` whose plan call plans everything it is given, and whose uploader
 * mints a videoId per file. Override piecemeal per test.
 */
function deps(over: Partial<BatchRunDeps> = {}): BatchRunDeps {
  let n = 0;
  return {
    uploadVideo: vi.fn(async () => ({ videoId: `vid-${(n += 1)}` })),
    isCancelled: (err) => (err as { name?: string })?.name === "UploadCancelledError",
    fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes("/api/videos/from-drive")) {
        return jsonResponse(200, { videoId: `drive-vid-${(n += 1)}` });
      }
      const sent = JSON.parse(String(init?.body ?? "{}")) as {
        items: { ref: string }[];
      };
      return jsonResponse(200, {
        outcomes: sent.items.map((i) => ({
          ref: i.ref,
          status: "planned",
          postId: `post-${i.ref}`,
        })),
      });
    }) as unknown as typeof fetch,
    ...over,
  };
}

/** The body of the `/api/posts/batch-plan` call, or null if it never happened. */
function planBody(d: BatchRunDeps): { items: { ref: string; videoId?: string }[] } | null {
  const calls = (d.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  const call = calls.find((c) => String(c[0]).includes("/api/posts/batch-plan"));
  if (!call) return null;
  return JSON.parse(String((call[1] as RequestInit).body));
}

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ file 13 failing does not lose the other nineteen", () => {
  it("plans 19 and reports 1 failure, with ALL 20 accounted for", async () => {
    let call = 0;
    const d = deps({
      uploadVideo: vi.fn(async () => {
        call += 1;
        if (call === 13) throw new Error("connection reset");
        return { videoId: `vid-${call}` };
      }),
    });
    const items = Array.from({ length: 20 }, (_, i) => uploadItem(i + 1));

    const { outcomes } = await runBatchPlan({ items, deps: d });

    // Every submitted item is present. "17 outcomes for 20 files" is the shape
    // of a bug that looks like success.
    expect(outcomes).toHaveLength(20);
    expect(outcomes.filter((o) => o.status === "planned")).toHaveLength(19);
    const bad = outcomes.find((o) => o.ref === "r13");
    expect(bad?.status).toBe("failed");
    if (bad?.status !== "failed") return;
    expect(bad.phase).toBe("source");
    expect(bad.code).toBe("UPLOAD_FAILED");
    expect(bad.message).toContain("connection reset");
  });

  it("keeps uploading AFTER the failure — 14..20 are attempted, not skipped", async () => {
    let call = 0;
    const upload = vi.fn(async () => {
      call += 1;
      if (call === 13) throw new Error("boom");
      return { videoId: `vid-${call}` };
    });
    const d = deps({ uploadVideo: upload });
    await runBatchPlan({
      items: Array.from({ length: 20 }, (_, i) => uploadItem(i + 1)),
      deps: d,
    });
    expect(upload).toHaveBeenCalledTimes(20);
  });

  it("⛳ NEVER sends a source-failed item to the planner", async () => {
    // Submitting it anyway would plan an EMPTY row where the creator's video
    // should be, and report it as a success.
    const d = deps({
      uploadVideo: vi.fn(async (file: File) =>
        file.name === "clip-2.mp4"
          ? Promise.reject(new Error("nope"))
          : { videoId: "vid-ok" },
      ) as BatchRunDeps["uploadVideo"],
    });
    await runBatchPlan({ items: [uploadItem(1), uploadItem(2), uploadItem(3)], deps: d });

    const body = planBody(d);
    expect(body?.items.map((i) => i.ref)).toEqual(["r1", "r3"]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Drive is a peer source, and its rate limit is a first-class outcome", () => {
  it("imports each Drive file through the single-link importer", async () => {
    const d = deps();
    await runBatchPlan({ items: [driveItem(1)], deps: d });
    const calls = (d.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const importCall = calls.find((c) => String(c[0]) === "/api/videos/from-drive");
    expect(importCall).toBeTruthy();
    expect(JSON.parse(String((importCall![1] as RequestInit).body))).toEqual({
      driveUrl: driveShareLink("fileid10000000"),
    });
  });

  it("the share link it builds is one the importer can actually parse", async () => {
    // `from-drive` extracts the id from `/file/d/<id>`; `from-drive-folder`
    // hands back bare ids. Getting this join wrong presents as "every Drive
    // file failed" rather than as a link-format bug.
    expect(driveShareLink("abc123")).toMatch(/\/file\/d\/abc123(\/|$)/);
  });

  it("⛳ a 429 is RATE_LIMITED, not a generic import failure", async () => {
    // The importer is capped at 10/min, so a folder of twenty rate-limits BY
    // CONSTRUCTION. It is the one failure guaranteed to succeed on retry, and
    // telling the creator "import failed" for a perfectly good file is wrong.
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL) =>
        String(url).includes("/api/videos/from-drive")
          ? jsonResponse(429, { error: "You're importing from Drive too quickly." })
          : jsonResponse(200, { outcomes: [] }),
      ) as unknown as typeof fetch,
    });
    const { outcomes } = await runBatchPlan({ items: [driveItem(1)], deps: d });
    expect(outcomes[0].status).toBe("failed");
    if (outcomes[0].status !== "failed") return;
    expect(outcomes[0].code).toBe("RATE_LIMITED");
    expect(outcomes[0].message).toContain("too quickly");
  });

  it("a non-429 Drive refusal keeps the server's sentence", async () => {
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL) =>
        String(url).includes("/api/videos/from-drive")
          ? jsonResponse(400, { error: "Make sure the file is publicly accessible." })
          : jsonResponse(200, { outcomes: [] }),
      ) as unknown as typeof fetch,
    });
    const { outcomes } = await runBatchPlan({ items: [driveItem(1)], deps: d });
    if (outcomes[0].status !== "failed") throw new Error("expected a failure");
    expect(outcomes[0].code).toBe("DRIVE_IMPORT_FAILED");
    expect(outcomes[0].message).toContain("publicly accessible");
  });

  it("a mixed batch runs both sources in one pass", async () => {
    const d = deps();
    const { outcomes } = await runBatchPlan({
      items: [uploadItem(1), driveItem(1), uploadItem(2)],
      deps: d,
    });
    expect(outcomes.filter((o) => o.status === "planned")).toHaveLength(3);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a refused batch is every item's failure, in the server's own words", () => {
  it("a 402 premium refusal reports the shortfall on every row", async () => {
    const detail =
      "20 premium posts costs 40 credits. You have 2 credits — top up, or unmark some.";
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL) =>
        String(url).includes("/api/posts/batch-plan")
          ? jsonResponse(402, { error: detail })
          : jsonResponse(200, { videoId: "v" }),
      ) as unknown as typeof fetch,
    });
    const { outcomes } = await runBatchPlan({
      items: [uploadItem(1), uploadItem(2)],
      deps: d,
    });
    expect(outcomes).toHaveLength(2);
    for (const o of outcomes) {
      expect(o.status).toBe("failed");
      if (o.status !== "failed") continue;
      // ⛳ The server's sentence is the only actionable thing on screen —
      // replacing it with "couldn't plan" deletes the number to top up by.
      expect(o.message).toBe(detail);
    }
  });

  it("a network failure on the plan call still reports every item", async () => {
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).includes("/api/posts/batch-plan")) throw new Error("offline");
        return jsonResponse(200, { videoId: "v" });
      }) as unknown as typeof fetch,
    });
    const { outcomes } = await runBatchPlan({ items: [uploadItem(1)], deps: d });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].status).toBe("failed");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("outcomes are matched by ref, never by index", () => {
  it("⛳ a PARTIAL, OUT-OF-ORDER answer names the right rows — index matching duplicates one and drops another", async () => {
    // The precise shape that makes `planned[i]` wrong rather than merely
    // fragile. The server reports on the LAST item only: correct behaviour is
    // r3 planned + r1/r2 reported as unanswered. Zipping by index instead
    // emits r3's outcome under r1's slot, so r3 appears TWICE (once planned,
    // once synthesised) and r1 vanishes from the report entirely.
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (!String(url).includes("/api/posts/batch-plan")) {
          return jsonResponse(200, { videoId: "v" });
        }
        const sent = JSON.parse(String(init?.body)) as { items: { ref: string }[] };
        const last = sent.items[sent.items.length - 1];
        return jsonResponse(200, {
          outcomes: [{ ref: last.ref, status: "planned", postId: "post-last" }],
        });
      }) as unknown as typeof fetch,
    });

    const { outcomes } = await runBatchPlan({
      items: [uploadItem(1), uploadItem(2), uploadItem(3)],
      deps: d,
    });

    // Exactly one outcome per submitted item, and no ref reported twice.
    expect(outcomes).toHaveLength(3);
    expect(new Set(outcomes.map((o) => o.ref)).size).toBe(3);
    const byRef = new Map(outcomes.map((o) => [o.ref, o]));
    expect(byRef.get("r3")?.status).toBe("planned");
    expect(byRef.get("r1")?.status).toBe("failed");
    expect(byRef.get("r2")?.status).toBe("failed");
  });

  it("attaches the right outcome when the server answers in reverse order", async () => {
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (!String(url).includes("/api/posts/batch-plan")) {
          return jsonResponse(200, { videoId: "v" });
        }
        const sent = JSON.parse(String(init?.body)) as { items: { ref: string }[] };
        return jsonResponse(200, {
          outcomes: [...sent.items].reverse().map((i, idx) => ({
            ref: i.ref,
            ...(idx === 0
              ? {
                  status: "failed",
                  phase: "plan",
                  code: "DAY_CAP_REACHED",
                  message: "no room",
                }
              : { status: "planned", postId: `post-${i.ref}` }),
          })),
        });
      }) as unknown as typeof fetch,
    });

    const { outcomes } = await runBatchPlan({
      items: [uploadItem(1), uploadItem(2), uploadItem(3)],
      deps: d,
    });
    const byRef = new Map(outcomes.map((o) => [o.ref, o]));
    // The server marked the LAST-sent ref (r3) as the cap failure.
    expect(byRef.get("r3")?.status).toBe("failed");
    expect(byRef.get("r1")?.status).toBe("planned");
    expect(byRef.get("r2")?.status).toBe("planned");
  });

  it("an item the server said nothing about is still reported", async () => {
    // Silence must not read as success.
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (!String(url).includes("/api/posts/batch-plan")) {
          return jsonResponse(200, { videoId: "v" });
        }
        const sent = JSON.parse(String(init?.body)) as { items: { ref: string }[] };
        return jsonResponse(200, {
          outcomes: sent.items
            .slice(0, 1)
            .map((i) => ({ ref: i.ref, status: "planned", postId: "p" })),
        });
      }) as unknown as typeof fetch,
    });
    const { outcomes } = await runBatchPlan({
      items: [uploadItem(1), uploadItem(2)],
      deps: d,
    });
    expect(outcomes).toHaveLength(2);
    const orphan = outcomes.find((o) => o.ref === "r2");
    expect(orphan?.status).toBe("failed");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("retrying re-runs the failures and ONLY the failures", () => {
  it("⛳ carries a resolved videoId forward, so a 400 MB file is not re-uploaded", async () => {
    // The row INSERT failed, not the upload. Re-uploading would waste the
    // transfer and orphan the Video row that already exists.
    const upload = vi.fn(async () => ({ videoId: "vid-1" }));
    const d = deps({
      uploadVideo: upload,
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (!String(url).includes("/api/posts/batch-plan")) {
          return jsonResponse(200, { videoId: "v" });
        }
        const sent = JSON.parse(String(init?.body)) as { items: { ref: string }[] };
        return jsonResponse(200, {
          outcomes: sent.items.map((i) => ({
            ref: i.ref,
            status: "failed",
            phase: "plan",
            code: "ROW_FAILED",
            message: "db hiccup",
          })),
        });
      }) as unknown as typeof fetch,
    });

    const first = await runBatchPlan({ items: [uploadItem(1)], deps: d });
    expect(first.retryItems).toHaveLength(1);
    expect(first.retryItems[0].videoId).toBe("vid-1");

    // Second pass with the SAME deps: the uploader must not be called again.
    const d2 = deps();
    await runBatchPlan({ items: first.retryItems, deps: d2 });
    expect(d2.uploadVideo).not.toHaveBeenCalled();
    expect(planBody(d2)?.items[0].videoId).toBe("vid-1");
  });

  it("omits a day-cap deferral from the retry set", async () => {
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (!String(url).includes("/api/posts/batch-plan")) {
          return jsonResponse(200, { videoId: "v" });
        }
        const sent = JSON.parse(String(init?.body)) as { items: { ref: string }[] };
        return jsonResponse(200, {
          outcomes: sent.items.map((i, idx) => ({
            ref: i.ref,
            status: "failed",
            phase: "plan",
            code: idx === 0 ? "DAY_CAP_REACHED" : "ROW_FAILED",
            message: "x",
          })),
        });
      }) as unknown as typeof fetch,
    });
    const { retryItems } = await runBatchPlan({
      items: [uploadItem(1), uploadItem(2)],
      deps: d,
    });
    expect(retryItems.map((i) => i.ref)).toEqual(["r2"]);
  });

  it("never puts a PLANNED item in the retry set", async () => {
    const d = deps();
    const { retryItems } = await runBatchPlan({
      items: [uploadItem(1), uploadItem(2)],
      deps: d,
    });
    expect(retryItems).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("cancelling", () => {
  it("reports the remaining items as CANCELLED and stops sourcing", async () => {
    const controller = new AbortController();
    const upload = vi.fn(async () => {
      controller.abort();
      return { videoId: "vid-1" };
    });
    const d = deps({ uploadVideo: upload });

    const { outcomes } = await runBatchPlan({
      items: [uploadItem(1), uploadItem(2), uploadItem(3)],
      deps: d,
      signal: controller.signal,
    });

    expect(upload).toHaveBeenCalledTimes(1);
    const byRef = new Map(outcomes.map((o) => [o.ref, o]));
    expect(byRef.get("r2")?.status).toBe("failed");
    if (byRef.get("r2")?.status !== "failed") return;
    expect((byRef.get("r2") as Extract<BatchOutcome, { status: "failed" }>).code).toBe(
      "CANCELLED",
    );
    // The one that DID upload is still planned — a cancel must not throw away
    // work already paid for in bandwidth.
    expect(byRef.get("r1")?.status).toBe("planned");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the wire payload", () => {
  it("does not send a per-item rail toggle — the server stamps the campaign", async () => {
    const d = deps();
    await runBatchPlan({
      items: [uploadItem(1), uploadItem(2, { premiumRail: true })],
      deps: d,
    });
    const body = planBody(d) as unknown as {
      items: { ref: string; premiumRail?: boolean }[];
    };
    expect(body.items[0].premiumRail).toBeUndefined();
    expect(body.items[1].premiumRail).toBeUndefined();
  });

  it("makes no plan call at all when every source failed", async () => {
    const d = deps({
      uploadVideo: vi.fn(async () => {
        throw new Error("all dead");
      }),
    });
    const { outcomes } = await runBatchPlan({
      items: [uploadItem(1), uploadItem(2)],
      deps: d,
    });
    expect(planBody(d)).toBeNull();
    expect(outcomes).toHaveLength(2);
  });
});
