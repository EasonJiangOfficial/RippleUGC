/**
 * BATCH POSTING — the RUN.
 *
 * Owner: *"creators should be able to upload multiple finished videos and
 * schedule them"*. These videos PUBLISH, which makes this flow's failure modes
 * strictly worse than batch planning's — a wrong outcome here is a real post
 * going out, or real credits taken twice.
 *
 * ═══ THE PROPERTY EVERY TEST IN THIS FILE ORBITS ══════════════════════════
 * A batch of N costs exactly what N single posts cost, because it IS N single
 * posts: the run calls `POST /api/posts` — the real, only creator route, with
 * its `canCreatePost` cap, its compliance gates and its `PREMIUM_POST` debit
 * posted atomically inside each insert's transaction — once per video. There is
 * no `POST /api/posts/batch-post`, and the first test below is what stops one
 * from quietly appearing.
 */
import { describe, it, expect, vi } from "vitest";

import {
  runBatchPost,
  type BatchPostRunItem,
  type BatchPostTargets,
} from "@/lib/planner/batch-post-run";
import type { BatchRunDeps } from "@/lib/planner/batch-plan-run";
import type { BatchOutcome } from "@/lib/planner/batch-plan";

// ─── Harness ────────────────────────────────────────────────────────────────

function item(n: number, over: Partial<BatchPostRunItem> = {}): BatchPostRunItem {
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

const TARGETS: BatchPostTargets = {
  accountIds: ["acc-1", "acc-2"],
  campaignId: "camp-1",
  premiumRail: false,
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

/** Uploads mint a videoId; every `POST /api/posts` succeeds. Override per test. */
function deps(over: Partial<BatchRunDeps> = {}): BatchRunDeps {
  let n = 0;
  let posts = 0;
  return {
    uploadVideo: vi.fn(async () => ({ videoId: `vid-${(n += 1)}` })),
    isCancelled: (err) =>
      (err as { name?: string })?.name === "UploadCancelledError",
    fetch: vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("/api/videos/from-drive")) {
        return jsonResponse(200, { videoId: `drive-vid-${(n += 1)}` });
      }
      return jsonResponse(201, { id: `post-${(posts += 1)}` });
    }) as unknown as typeof fetch,
    ...over,
  };
}

/** Every `POST /api/posts` body the run sent, in order. */
function postBodies(d: BatchRunDeps): Record<string, unknown>[] {
  return (d.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]) === "/api/posts")
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)));
}

function outcome(outcomes: readonly BatchOutcome[], ref: string): BatchOutcome {
  const o = outcomes.find((x) => x.ref === ref);
  if (!o) throw new Error(`no outcome for ${ref}`);
  return o;
}

// ═══════════════════════════════════════════════════════════════════════════

describe("N videos become N real single posts", () => {
  it("⛳ calls POST /api/posts once per video, and calls NOTHING else that creates", async () => {
    const d = deps();
    const { outcomes } = await runBatchPost({
      batchRunId: "run-1",
      items: [item(1), item(2), item(3)],
      targets: TARGETS,
      deps: d,
    });

    const calls = (d.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => String(c[0]),
    );
    expect(calls).toEqual(["/api/posts", "/api/posts", "/api/posts"]);
    // The batch-PLAN endpoint mints targetless, FREE rows. Reaching it from
    // here would mean twenty videos that never publish and never charge — the
    // exact collapse of the two flows this feature must not make.
    expect(calls).not.toContain("/api/posts/batch-plan");
    expect(outcomes.filter((o) => o.status === "planned")).toHaveLength(3);
  });

  it("⛳ every post carries the SAME target set — one batch, one destination", async () => {
    const d = deps();
    await runBatchPost({
      batchRunId: "run-1",
      items: [item(1), item(2)],
      targets: {
        accountIds: ["acc-1", "acc-2"],
        campaignId: "camp-1",
        hashtags: "#ugc",
        premiumRail: true,
        tiktokSettings: { "acc-1": { privacyLevel: "PUBLIC_TO_EVERYONE" } },
      },
      deps: d,
    });

    for (const body of postBodies(d)) {
      expect(body.accountIds).toEqual(["acc-1", "acc-2"]);
      expect(body.campaignId).toBe("camp-1");
      expect(body.hashtags).toBe("#ugc");
      expect(body.premiumRail).toBeUndefined();
      expect(body.tiktokSettings).toEqual({
        "acc-1": { privacyLevel: "PUBLIC_TO_EVERYONE" },
      });
    }
  });

  it("⛳ the RAIL is per batch and reaches every post — the charge cannot differ per video", async () => {
    // `premiumRail` decides BOTH the destination and the price
    // (lib/scheduling/types.ts). If it reached only the first post, a creator
    // quoted "20 premium posts, 40 credits" would get one premium post and
    // nineteen free ones — a quote that lied in the product's favour.
    const d = deps();
    await runBatchPost({
      batchRunId: "run-1",
      items: [item(1), item(2), item(3)],
      targets: { ...TARGETS, premiumRail: true },
      deps: d,
    });
    expect(postBodies(d).map((b) => b.premiumRail)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("each video keeps its OWN caption, schedule instant and videoId", async () => {
    const d = deps();
    await runBatchPost({
      batchRunId: "run-1",
      items: [item(1), item(2)],
      targets: TARGETS,
      deps: d,
    });

    const bodies = postBodies(d);
    expect(bodies.map((b) => b.description)).toEqual(["caption 1", "caption 2"]);
    expect(bodies.map((b) => b.scheduledAt)).toEqual([
      new Date(Date.UTC(2026, 8, 1, 10)).toISOString(),
      new Date(Date.UTC(2026, 8, 1, 11)).toISOString(),
    ]);
    // Distinct — two posts pointing at one Video would publish the same clip.
    expect(new Set(bodies.map((b) => b.videoId)).size).toBe(2);
  });
});

describe("a refusal the single path would give, given per row", () => {
  it("⛳ the SERVER'S OWN sentence lands on the failing row, and only that row", async () => {
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { videoId: string };
        if (body.videoId === "vid-2") {
          return jsonResponse(400, {
            error:
              "TikTok account @glow.skin requires privacy + interaction settings. Please review the TikTok section in the planner.",
          });
        }
        return jsonResponse(201, { id: `post-${body.videoId}` });
      }) as unknown as typeof fetch,
    });

    const { outcomes } = await runBatchPost({
      batchRunId: "run-1",
      items: [item(1), item(2), item(3)],
      targets: TARGETS,
      deps: d,
    });

    const bad = outcome(outcomes, "r2");
    expect(bad.status).toBe("failed");
    if (bad.status !== "failed") throw new Error("unreachable");
    expect(bad.code).toBe("REFUSED");
    expect(bad.message).toMatch(/@glow\.skin requires privacy/);

    // ⛳ AND THE OTHERS STILL WENT. One item's refusal must never unwind the
    // batch — that is the whole reason each item is its own request.
    expect(outcome(outcomes, "r1").status).toBe("planned");
    expect(outcome(outcomes, "r3").status).toBe("planned");
  });

  it("a rule-refusal is NOT retryable; a rate limit and a 5xx are", async () => {
    const byVideo: Record<string, Response> = {};
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { videoId: string };
        return (
          byVideo[body.videoId] ?? jsonResponse(201, { id: `post-${body.videoId}` })
        );
      }) as unknown as typeof fetch,
    });
    byVideo["vid-1"] = jsonResponse(403, { error: "Daily post limit reached" });
    byVideo["vid-2"] = jsonResponse(429, { error: "Too many requests." });
    byVideo["vid-3"] = jsonResponse(500, { error: "Internal server error" });

    const { outcomes, retryItems } = await runBatchPost({
      batchRunId: "run-1",
      items: [item(1), item(2), item(3)],
      targets: TARGETS,
      deps: d,
    });

    const codes = outcomes.map((o) =>
      o.status === "failed" ? o.code : "planned",
    );
    expect(codes).toEqual(["REFUSED", "RATE_LIMITED", "ROW_FAILED"]);
    // The plan cap will refuse identically until tomorrow; a button guaranteed
    // to do nothing is worse than no button.
    expect(retryItems.map((i) => i.ref)).toEqual(["r2", "r3"]);
  });

  it("⛳ a retry carries the resolved videoId — it never re-uploads or re-charges", async () => {
    const d = deps({
      fetch: vi.fn(async () =>
        jsonResponse(500, { error: "Internal server error" }),
      ) as unknown as typeof fetch,
    });
    const { retryItems } = await runBatchPost({
      batchRunId: "run-1",
      items: [item(1)],
      targets: TARGETS,
      deps: d,
    });
    expect(retryItems[0].videoId).toBe("vid-1");

    // The retry pass uploads NOTHING — the Video row already exists, and a
    // second upload would both waste the transfer and orphan the first.
    const d2 = deps();
    await runBatchPost({ batchRunId: "run-1", items: retryItems, targets: TARGETS, deps: d2 });
    expect(d2.uploadVideo).not.toHaveBeenCalled();
  });
});

describe("credits: a refusal stops the batch instead of firing N doomed requests", () => {
  it("⛳ after the first 402 the rest are refused WITHOUT another POST", async () => {
    // A balance does not go up mid-batch. Continuing would burn the route's
    // 30/min budget on requests that cannot succeed and bury the one sentence
    // that says what to do.
    const d = deps({
      fetch: vi.fn(async () =>
        jsonResponse(402, {
          error: "20 premium posts cost 40 credits. You have 2 — top up, or unmark some.",
        }),
      ) as unknown as typeof fetch,
    });

    const { outcomes } = await runBatchPost({
      batchRunId: "run-1",
      items: [item(1), item(2), item(3), item(4)],
      targets: { ...TARGETS, premiumRail: true },
      deps: d,
    });

    const posted = (d.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => String(c[0]) === "/api/posts",
    );
    expect(posted).toHaveLength(1);

    // Every item is still accounted for, and every one carries the real reason.
    expect(outcomes).toHaveLength(4);
    for (const o of outcomes) {
      expect(o.status).toBe("failed");
      if (o.status !== "failed") throw new Error("unreachable");
      expect(o.code).toBe("REFUSED");
      expect(o.message).toMatch(/top up, or unmark some/);
    }
  });
});

describe("an upload that fails costs only its own item", () => {
  it("⛳ the failed file is never posted, and the rest are", async () => {
    let n = 0;
    const d = deps({
      uploadVideo: vi.fn(async () => {
        n += 1;
        if (n === 2) throw new Error("Upload failed: connection reset");
        return { videoId: `vid-${n}` };
      }),
    });

    const { outcomes } = await runBatchPost({
      batchRunId: "run-1",
      items: [item(1), item(2), item(3)],
      targets: TARGETS,
      deps: d,
    });

    const bad = outcome(outcomes, "r2");
    expect(bad.status).toBe("failed");
    if (bad.status !== "failed") throw new Error("unreachable");
    expect(bad.code).toBe("UPLOAD_FAILED");
    expect(bad.phase).toBe("source");

    // ⚠️ NEVER SENT. An item with no video would schedule a BLANK in place of
    // the video the creator chose.
    expect(postBodies(d)).toHaveLength(2);
    expect(postBodies(d).map((b) => b.videoId)).toEqual(["vid-1", "vid-3"]);
  });

  it("every submitted item appears in outcomes exactly once", async () => {
    // "17 outcomes for 20 files" is the shape of a bug that looks like success.
    const d = deps({
      uploadVideo: vi.fn(async () => {
        throw new Error("nope");
      }),
    });
    const items = [item(1), item(2), item(3), item(4), item(5)];
    const { outcomes } = await runBatchPost({ batchRunId: "run-1", items, targets: TARGETS, deps: d });
    expect(outcomes.map((o) => o.ref).sort()).toEqual(
      items.map((i) => i.ref).sort(),
    );
  });
});

describe("a 2xx with no id is UNKNOWN_COMMIT — retryable, because the replay is idempotent", () => {
  /**
   * ⚠️ THIS TEST WAS REVERSED ON PURPOSE (2026-08, Codex HIGH). It used to
   * assert `REFUSED` + `retryItems` empty, on the reasoning that "a 2xx means
   * the post WAS created and charged, so re-running it would charge a second
   * copy". The first half of that is right and the second half is no longer
   * true, and the OLD shape was itself half the defect:
   *
   *   · `REFUSED` claims the SERVER APPLIED A RULE and created nothing. Here
   *     the opposite happened. The code lied about the state of the world.
   *   · Refusing the retry stranded the creator with a post they could neither
   *     confirm nor finish, and the sibling path (a network throw) was labelled
   *     retryable `ROW_FAILED` anyway — so the double charge was reachable
   *     through the door next to this one.
   *
   * The invariant "a retry must not schedule or charge a second copy" is
   * UNCHANGED and is now enforced where it belongs: the route recognises the
   * replayed `(batchRunId, ref)` and hands back the original post. This asserts
   * the reporting half; the route half is
   * `__tests__/api/posts-route-batch-idempotency.test.ts`.
   */
  it("⛳ reports UNKNOWN_COMMIT and offers the retry", async () => {
    const d = deps({
      fetch: vi.fn(async () => jsonResponse(201, {})) as unknown as typeof fetch,
    });
    const { outcomes, retryItems } = await runBatchPost({
      batchRunId: "run-1",
      items: [item(1)],
      targets: TARGETS,
      deps: d,
    });
    const o = outcome(outcomes, "r1");
    expect(o.status).toBe("failed");
    if (o.status !== "failed") throw new Error("unreachable");
    expect(o.code).toBe("UNKNOWN_COMMIT");
    // The creator is told the retry is safe, not told to go audit the planner.
    expect(o.message).toMatch(/won't schedule or charge a second copy/);
    expect(retryItems.map((i) => i.ref)).toEqual(["r1"]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ⛳ "NO UGC DEAL", PER ROW — the choice has to survive the wire
// ═══════════════════════════════════════════════════════════════════════════
// `postNeedsApproval` (lib/approval/gate.ts) branches on the post's campaign
// and the BRAND branch wins: with a brand-owned deal attached, the gate reads
// `campaign.requireApproval` and never looks at `creatorRequireApproval`. A row
// the creator moved off the deal that silently keeps the batch's id is
// therefore evaluated by the wrong branch, against a flag they do not own.
describe("a row's own deal, including the explicit absence of one", () => {
  it("⛳ an explicit null row sends NO campaignId — it does not inherit the batch's", async () => {
    const d = deps();
    await runBatchPost({
      items: [item(1, { campaignId: null }), item(2)],
      batchRunId: "run-deal-null",
      targets: TARGETS, // batch deal is camp-1
      deps: d,
    });

    const [first, second] = postBodies(d);
    expect("campaignId" in first).toBe(false);
    // …and a row that never chose still follows the batch.
    expect(second.campaignId).toBe("camp-1");
  });

  it("a row's own id still beats the batch's", async () => {
    const d = deps();
    await runBatchPost({
      items: [item(1, { campaignId: "camp-2" })],
      batchRunId: "run-deal-own",
      targets: TARGETS,
      deps: d,
    });
    expect(postBodies(d)[0].campaignId).toBe("camp-2");
  });

  it("⛳ a retry carries the explicit null forward, not the batch deal", async () => {
    // The retry rebuilds the item list. Dropping the sentinel there would make
    // the second attempt post under a deal the first one refused.
    const d = deps({
      fetch: vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).includes("/api/videos/from-drive")) {
          return jsonResponse(200, { videoId: "drive-vid-1" });
        }
        return jsonResponse(503, { error: "upstream" });
      }) as unknown as typeof fetch,
    });
    const { retryItems } = await runBatchPost({
      items: [item(1, { campaignId: null })],
      batchRunId: "run-deal-retry",
      targets: TARGETS,
      deps: d,
    });
    expect(retryItems).toHaveLength(1);
    expect(retryItems[0].campaignId).toBeNull();
  });
});
