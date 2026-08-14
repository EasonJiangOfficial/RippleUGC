/**
 * Exhaustive transition-table tests for lib/discord/trending/deliver.ts (U5).
 *
 * The "pure core" describe blocks below (everything except "claimTrendDelivery
 * — DB glue") use ZERO mocking — no `vi.mock`, no fake timers, no Prisma
 * client — because the functions under test import nothing but plain data in
 * and plain data out. That absence of mocking IS the proof that the module is
 * free of Discord/network/database side effects, not just a claim in a
 * comment.
 */
import { describe, it, expect, vi } from "vitest";
import {
  applyFailureResult,
  applyEmbedSuccess,
  applyThreadSuccess,
  applyChunkSuccess,
  applyTranscriptFound,
  applyTranscriptMiss,
  applyAsrBudgetExhausted,
  applyAsrDeadlineExceeded,
  isAsrDeadlineExceeded,
  nextAction,
  buildClaimData,
  buildChunkNonce,
  mintNonce,
  claimTrendDelivery,
  ASR_WAIT_DEADLINE_MS,
  TRANSCRIPT_RETRY_DELAY_MS,
  MAX_PHASE_ATTEMPTS,
  DISCORD_NONCE_MAX_LENGTH,
  NONCE_LENGTH,
  type DeliveryState,
} from "@/lib/discord/trending/deliver";
import { nextAsrBudgetResetAt } from "@/lib/inspiration/asr-budget";

const NOW = new Date("2026-08-13T12:00:00.000Z");

/** A fresh CLAIMED row, exactly as `claimTrendDelivery` would produce. */
function claimedState(overrides: Partial<DeliveryState> = {}): DeliveryState {
  return {
    status: "CLAIMED",
    failedPhase: null,
    discordMessageId: null,
    threadId: null,
    chunkCount: null,
    chunksSent: 0,
    attempts: 0,
    nextAttemptAt: null,
    lastErrorKind: null,
    lastErrorCode: null,
    lastErrorAt: null,
    claimedAt: NOW,
    completedAt: null,
    ...overrides,
  };
}

describe("the happy path — every phase in order", () => {
  it("CLAIMED -> EMBED_SENT -> (transcript found) -> THREAD_CREATED -> chunks -> COMPLETE", () => {
    let state = claimedState();
    expect(nextAction(state, NOW)).toEqual({ type: "send_embed" });

    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    expect(state.status).toBe("EMBED_SENT");
    expect(state.discordMessageId).toBe("msg-1");
    expect(nextAction(state, NOW)).toEqual({ type: "resolve_transcript" });

    state = { ...state, ...applyTranscriptFound(state, 3, NOW) };
    expect(state.chunkCount).toBe(3);
    // status is unchanged (still EMBED_SENT) — chunkCount alone flips the decision.
    expect(state.status).toBe("EMBED_SENT");
    expect(nextAction(state, NOW)).toEqual({ type: "create_thread" });

    state = { ...state, ...applyThreadSuccess(state, "thread-1", NOW) };
    expect(state.status).toBe("THREAD_CREATED");
    expect(nextAction(state, NOW)).toEqual({ type: "send_chunk", index: 0 });

    state = { ...state, ...applyChunkSuccess(state, 0, 3, NOW) };
    expect(state.chunksSent).toBe(1);
    expect(state.status).toBe("THREAD_CREATED");
    expect(nextAction(state, NOW)).toEqual({ type: "send_chunk", index: 1 });

    state = { ...state, ...applyChunkSuccess(state, 1, 3, NOW) };
    expect(nextAction(state, NOW)).toEqual({ type: "send_chunk", index: 2 });

    state = { ...state, ...applyChunkSuccess(state, 2, 3, NOW) };
    expect(state.status).toBe("COMPLETE");
    expect(state.completedAt).toEqual(NOW);
    expect(nextAction(state, NOW)).toEqual({ type: "done" });
  });

  it("a transcript cache HIT (no AWAITING_TRANSCRIPT detour) goes straight to create_thread", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    // No applyTranscriptMiss call at all — the common case (plan §4.5 step 5).
    state = { ...state, ...applyTranscriptFound(state, 1, NOW) };
    expect(nextAction(state, NOW)).toEqual({ type: "create_thread" });
  });
});

describe("ugly path 1 — crash after claim, before any send", () => {
  it("a freshly-claimed row (no discordMessageId) always resumes at send_embed, never anything else", () => {
    // This IS the crash-after-claim scenario: claim committed, process died
    // before the embed POST ever left the machine. The row on disk is
    // indistinguishable from "about to send for the first time" — which is
    // exactly correct: nothing was sent, so nothing needs deduping.
    const state = claimedState();
    expect(nextAction(state, NOW)).toEqual({ type: "send_embed" });
  });
});

describe("ugly path 2 — thread created but not recorded (ambiguous THREAD outcome)", () => {
  it("first ambiguous THREAD outcome -> UNKNOWN_SEND_RESULT, retry granted immediately", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptFound(state, 2, NOW) };

    const { delivery } = applyFailureResult(state, "THREAD", { kind: "ambiguous" }, NOW);
    state = { ...state, ...delivery };
    expect(state.status).toBe("UNKNOWN_SEND_RESULT");
    expect(state.failedPhase).toBe("THREAD");
    // Retry is immediate (now), not delayed — Discord's enforce_nonce dedup
    // window is only "a few minutes", so a slow resume would risk a double-post.
    expect(state.nextAttemptAt).toEqual(NOW);
    expect(nextAction(state, NOW)).toEqual({ type: "create_thread" });
  });

  it("a SECOND consecutive ambiguous THREAD outcome exhausts the retry -> reconcile, never a second create_thread", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptFound(state, 2, NOW) };
    state = { ...state, ...applyFailureResult(state, "THREAD", { kind: "ambiguous" }, NOW).delivery };

    // The retry itself ALSO comes back ambiguous.
    const { delivery } = applyFailureResult(state, "THREAD", { kind: "ambiguous" }, NOW);
    state = { ...state, ...delivery };
    expect(state.status).toBe("UNKNOWN_SEND_RESULT");
    expect(state.nextAttemptAt).toBeNull();
    // Never re-creates the thread — "a message can hold only one thread"
    // (plan §4.3 step 4). Resuming must reconcile (read the message back),
    // not attempt a second create.
    expect(nextAction(state, NOW)).toEqual({ type: "reconcile", phase: "THREAD" });
  });

  it("RED PROOF — a prior RATE-LIMITED failure must not consume the ambiguous retry budget", () => {
    // This is the exact bug this suite caught during development: an early
    // version gated "already retried" on the shared `attempts` counter
    // (`attempts > 1`), which any unrelated RETRYABLE failure before the
    // first ambiguous outcome would silently pre-consume. Reproduced here
    // against the SAME exported function so a future regression re-trips it.
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptFound(state, 2, NOW) };

    // One rate-limited THREAD attempt first (bumps `attempts` to 1, status RETRYABLE).
    state = {
      ...state,
      ...applyFailureResult(state, "THREAD", { kind: "rate_limited", retryAfterMs: 1000 }, NOW, {
        jitterMs: () => 0,
      }).delivery,
    };
    expect(state.status).toBe("RETRYABLE");
    expect(state.attempts).toBe(1);

    // THEN the first ever ambiguous outcome for this phase.
    const { delivery } = applyFailureResult(state, "THREAD", { kind: "ambiguous" }, NOW);
    state = { ...state, ...delivery };

    // A buggy `attempts > MAX_AMBIGUOUS_AUTO_RETRIES` (with the constant at 1)
    // would see attempts=2 here and wrongly treat this as "already retried",
    // producing nextAttemptAt: null and a "reconcile" action — WITHOUT ever
    // actually attempting the retry. The fix reads prior `status` instead.
    expect(state.nextAttemptAt).toEqual(NOW);
    expect(nextAction(state, NOW)).toEqual({ type: "create_thread" });
  });
});

describe("ugly path 3 — some transcript chunks sent, then a failure", () => {
  it("chunks 0 and 1 land, chunk 2 rate-limits -> resume picks up at index 2, never re-sends 0/1", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptFound(state, 3, NOW) };
    state = { ...state, ...applyThreadSuccess(state, "thread-1", NOW) };
    state = { ...state, ...applyChunkSuccess(state, 0, 3, NOW) };
    state = { ...state, ...applyChunkSuccess(state, 1, 3, NOW) };
    expect(state.chunksSent).toBe(2);

    const { delivery } = applyFailureResult(
      state,
      "CHUNKS",
      { kind: "rate_limited", retryAfterMs: 2000 },
      NOW,
      { jitterMs: () => 0 },
    );
    state = { ...state, ...delivery };
    expect(state.status).toBe("RETRYABLE");
    expect(state.failedPhase).toBe("CHUNKS");
    // chunksSent is UNTOUCHED by the failure — the resume authority.
    expect(state.chunksSent).toBe(2);
    expect(state.nextAttemptAt).toEqual(new Date(NOW.getTime() + 2000));
    expect(nextAction(state, new Date(NOW.getTime() + 2000))).toEqual({
      type: "send_chunk",
      index: 2,
    });
  });

  it("sending a chunk out of order throws — resume correctness depends on strict order", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptFound(state, 3, NOW) };
    state = { ...state, ...applyThreadSuccess(state, "thread-1", NOW) };
    // chunksSent is 0; attempting to record chunk 1 first must throw.
    expect(() => applyChunkSuccess(state, 1, 3, NOW)).toThrow(/out of order/);
  });
});

describe("ugly path 4 — permission lost mid-delivery (403/404 at every phase)", () => {
  it("403 during EMBED -> BLOCKED_PERMISSION, no auto-retry, ever", () => {
    const state = claimedState();
    const { delivery } = applyFailureResult(state, "EMBED", { kind: "forbidden" }, NOW);
    const next = { ...state, ...delivery };
    expect(next.status).toBe("BLOCKED_PERMISSION");
    expect(next.nextAttemptAt).toBeNull();
    expect(nextAction(next, NOW)).toEqual({ type: "blocked" });
    // Still "blocked" a year later — never silently resumes.
    expect(nextAction(next, new Date(NOW.getTime() + 365 * 24 * 60 * 60_000))).toEqual({
      type: "blocked",
    });
  });

  it("404 during THREAD -> BLOCKED_PERMISSION", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptFound(state, 1, NOW) };
    const { delivery } = applyFailureResult(state, "THREAD", { kind: "not_found" }, NOW);
    state = { ...state, ...delivery };
    expect(state.status).toBe("BLOCKED_PERMISSION");
    expect(state.lastErrorCode).toBe(404);
  });

  it("403 mid-CHUNKS preserves chunksSent so a later manual retry resumes, not restarts", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptFound(state, 4, NOW) };
    state = { ...state, ...applyThreadSuccess(state, "thread-1", NOW) };
    state = { ...state, ...applyChunkSuccess(state, 0, 4, NOW) };
    const { delivery } = applyFailureResult(state, "CHUNKS", { kind: "forbidden" }, NOW);
    state = { ...state, ...delivery };
    expect(state.status).toBe("BLOCKED_PERMISSION");
    expect(state.chunksSent).toBe(1);
  });

  it("401 -> BLOCKED_PERMISSION on the delivery AND a configBlock patch (org circuit breaker)", () => {
    const state = claimedState();
    const { delivery, configBlock } = applyFailureResult(
      state,
      "EMBED",
      { kind: "unauthorized" },
      NOW,
    );
    expect(delivery.status).toBe("BLOCKED_PERMISSION");
    expect(delivery.lastErrorCode).toBe(401);
    expect(configBlock).toBeDefined();
    expect(configBlock!.blockedAt).toEqual(NOW);
    expect(configBlock!.blockedReason).toMatch(/401/);
  });

  it("only unauthorized produces a configBlock — every other failure kind leaves it undefined", () => {
    const state = claimedState();
    expect(
      applyFailureResult(state, "EMBED", { kind: "forbidden" }, NOW).configBlock,
    ).toBeUndefined();
    expect(
      applyFailureResult(state, "EMBED", { kind: "rate_limited", retryAfterMs: 1 }, NOW, {
        jitterMs: () => 0,
      }).configBlock,
    ).toBeUndefined();
  });
});

describe("429 -> RETRYABLE, synchronously, with jitter, no sleep ever", () => {
  it("sets nextAttemptAt = now + retryAfterMs + jitter and never blocks (returns synchronously)", () => {
    const state = claimedState();
    const result = applyFailureResult(
      state,
      "EMBED",
      { kind: "rate_limited", retryAfterMs: 5000 },
      NOW,
      { jitterMs: () => 12_345 },
    );
    // Not a Promise — proves there is no await/setTimeout inside: the whole
    // 429 handling path is a plain synchronous computation, so it can never
    // wedge a worker tick or outlive a cron lock (plan §6.2).
    expect(result).not.toBeInstanceOf(Promise);
    expect(result.delivery.status).toBe("RETRYABLE");
    expect(result.delivery.nextAttemptAt).toEqual(new Date(NOW.getTime() + 5000 + 12_345));
    expect(result.delivery.failedPhase).toBe("EMBED");
  });

  it("attempt ceiling: the MAX_PHASE_ATTEMPTS-th consecutive 429 gives up -> FAILED_TERMINAL", () => {
    let state = claimedState();
    for (let i = 1; i < MAX_PHASE_ATTEMPTS; i++) {
      const { delivery } = applyFailureResult(
        state,
        "EMBED",
        { kind: "rate_limited", retryAfterMs: 100 },
        NOW,
        { jitterMs: () => 0 },
      );
      state = { ...state, ...delivery };
      expect(state.status).toBe("RETRYABLE");
      expect(state.attempts).toBe(i);
    }
    const { delivery } = applyFailureResult(
      state,
      "EMBED",
      { kind: "rate_limited", retryAfterMs: 100 },
      NOW,
      { jitterMs: () => 0 },
    );
    state = { ...state, ...delivery };
    expect(state.status).toBe("FAILED_TERMINAL");
    expect(state.attempts).toBe(MAX_PHASE_ATTEMPTS);
    expect(state.completedAt).toEqual(NOW);
    expect(nextAction(state, NOW)).toEqual({ type: "done" });
  });

  it("a phase SUCCEEDING resets the attempt counter for the next phase's budget", () => {
    let state = claimedState();
    state = {
      ...state,
      ...applyFailureResult(state, "EMBED", { kind: "rate_limited", retryAfterMs: 100 }, NOW, {
        jitterMs: () => 0,
      }).delivery,
    };
    expect(state.attempts).toBe(1);
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    expect(state.attempts).toBe(0);
  });
});

describe("ugly path 5 — the same media arriving from BOTH TrendVideo and PublicCreatorVideo", () => {
  it("mediaIdentity is the sole collision key — sourceType/sourceId never gate it", () => {
    const trendVideoPayload = buildClaimData(
      {
        feedConfigId: "cfg-1",
        mediaIdentity: "INSTAGRAM:DFa1b2C3d4e",
        sourceType: "TREND_VIDEO",
        sourceId: "tv-1",
        postUrl: "https://www.instagram.com/reel/DFa1b2C3d4e/",
        trigger: "SCHEDULED",
      },
      NOW,
      "fixed-nonce-0001",
    );
    const publicCreatorPayload = buildClaimData(
      {
        feedConfigId: "cfg-1",
        mediaIdentity: "INSTAGRAM:DFa1b2C3d4e", // same real post, different table
        sourceType: "PUBLIC_CREATOR_VIDEO",
        sourceId: "pcv-9",
        postUrl: "https://www.instagram.com/reel/DFa1b2C3d4e/",
        trigger: "MANUAL",
      },
      NOW,
      "fixed-nonce-0002",
    );
    // The DB-unique tuple is identical between the two...
    expect(trendVideoPayload.feedConfigId).toBe(publicCreatorPayload.feedConfigId);
    expect(trendVideoPayload.mediaIdentity).toBe(publicCreatorPayload.mediaIdentity);
    // ...while provenance genuinely differs — proving sourceType/sourceId
    // are carried but never part of the identity (plan §3).
    expect(trendVideoPayload.sourceType).not.toBe(publicCreatorPayload.sourceType);
    expect(trendVideoPayload.sourceId).not.toBe(publicCreatorPayload.sourceId);
  });

  it("claimTrendDelivery: the second claim (PublicCreatorVideo) for the same mediaIdentity is refused, not double-inserted", async () => {
    const create = vi
      .fn()
      .mockResolvedValueOnce({ id: "d1", status: "CLAIMED" })
      .mockRejectedValueOnce({ code: "P2002" });
    const db = { discordTrendDelivery: { create } };

    const first = await claimTrendDelivery(
      db as never,
      {
        feedConfigId: "cfg-1",
        mediaIdentity: "INSTAGRAM:DFa1b2C3d4e",
        sourceType: "TREND_VIDEO",
        sourceId: "tv-1",
        postUrl: "https://www.instagram.com/reel/DFa1b2C3d4e/",
        trigger: "SCHEDULED",
      },
      NOW,
    );
    expect(first).toEqual({ claimed: true, delivery: { id: "d1", status: "CLAIMED" } });

    const second = await claimTrendDelivery(
      db as never,
      {
        feedConfigId: "cfg-1",
        mediaIdentity: "INSTAGRAM:DFa1b2C3d4e",
        sourceType: "PUBLIC_CREATOR_VIDEO",
        sourceId: "pcv-9",
        postUrl: "https://www.instagram.com/reel/DFa1b2C3d4e/",
        trigger: "MANUAL",
      },
      NOW,
    );
    expect(second).toEqual({ claimed: false, reason: "already_claimed" });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("an UNRELATED database error is never swallowed as 'already claimed'", async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error("connection reset"));
    const db = { discordTrendDelivery: { create } };
    await expect(
      claimTrendDelivery(
        db as never,
        {
          feedConfigId: "cfg-1",
          mediaIdentity: "INSTAGRAM:DFa1b2C3d4e",
          sourceType: "TREND_VIDEO",
          sourceId: "tv-1",
          postUrl: "https://www.instagram.com/reel/DFa1b2C3d4e/",
          trigger: "SCHEDULED",
        },
        NOW,
      ),
    ).rejects.toThrow("connection reset");
  });
});

describe("ASR / transcript wait handling (plan §4.5)", () => {
  it("a transcript miss sets AWAITING_TRANSCRIPT and a 10-minute nextAttemptAt", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    const patch = applyTranscriptMiss(state, NOW);
    state = { ...state, ...patch };
    expect(state.status).toBe("AWAITING_TRANSCRIPT");
    expect(state.failedPhase).toBe("TRANSCRIPT");
    expect(state.nextAttemptAt).toEqual(new Date(NOW.getTime() + TRANSCRIPT_RETRY_DELAY_MS));
    expect(nextAction(state, NOW)).toEqual({ type: "wait", until: state.nextAttemptAt });
    expect(nextAction(state, state.nextAttemptAt!)).toEqual({ type: "resolve_transcript" });
  });

  it("ASR budget exhaustion reuses nextAsrBudgetResetAt() VERBATIM — never a re-derived UTC boundary", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    const patch = applyAsrBudgetExhausted(state, NOW);
    expect(patch.status).toBe("AWAITING_TRANSCRIPT");
    expect(patch.nextAttemptAt).toEqual(nextAsrBudgetResetAt(NOW));
    expect(patch.lastErrorKind).toBe("asr_budget_exhausted");
  });

  it("budget exhaustion touches NOTHING but this one delivery patch — provably, by source inspection", async () => {
    // Structural proof, not an inference: this module has no way to write
    // TranscriptCache / unEnrichable / asrDeferredUntil, because it never
    // imports the DB client those live behind. Read the CHECKED-IN source
    // (not re-derive it) so a future edit that adds a stray prisma call
    // trips this immediately.
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(
      path.resolve(__dirname, "..", "deliver.ts"),
      "utf8",
    );
    // Actual import statements only — the module's doc comments legitimately
    // NAME "@/lib/prisma"/"TranscriptCache" in prose explaining what this
    // file deliberately does NOT touch, so a bare substring match would
    // false-positive on its own documentation.
    expect(src).not.toMatch(/from\s+["']@\/lib\/prisma["']/);
    expect(src).not.toMatch(/\bprisma\.transcriptCache\b/i);
    expect(src).not.toMatch(/\bunEnrichable\s*[:=]/);
    expect(src).not.toMatch(/\basrDeferredUntil\s*[:=]/);
  });

  it("still WAITS (doesn't re-probe early) while inside the 10-minute retry window", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptMiss(state, NOW) };
    const stillWaiting = new Date(NOW.getTime() + TRANSCRIPT_RETRY_DELAY_MS - 1000);
    expect(nextAction(state, stillWaiting)).toEqual({ type: "wait", until: state.nextAttemptAt });
  });

  it("just under the 24h deadline (but past the 10-min retry window) re-probes rather than giving up early", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptMiss(state, NOW) };
    const justUnderDeadline = new Date(state.claimedAt.getTime() + ASR_WAIT_DEADLINE_MS - 1000);
    expect(isAsrDeadlineExceeded(state, justUnderDeadline)).toBe(false);
    // Well past nextAttemptAt (10 min) but not yet at the 24h deadline —
    // must resolve_transcript again, NOT give up early.
    expect(nextAction(state, justUnderDeadline)).toEqual({ type: "resolve_transcript" });
  });

  it("24h with no transcript -> give_up_transcript, then FAILED_TERMINAL with failedPhase TRANSCRIPT, embed stays up", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptMiss(state, NOW) };
    const deadline = new Date(state.claimedAt.getTime() + ASR_WAIT_DEADLINE_MS);
    expect(nextAction(state, deadline)).toEqual({ type: "give_up_transcript" });

    const patch = applyAsrDeadlineExceeded(state, deadline);
    state = { ...state, ...patch };
    expect(state.status).toBe("FAILED_TERMINAL");
    expect(state.failedPhase).toBe("TRANSCRIPT");
    // The embed is never touched by this transition.
    expect(state.discordMessageId).toBe("msg-1");
    expect(nextAction(state, deadline)).toEqual({ type: "done" });
  });

  it("applyAsrDeadlineExceeded refuses to run before the deadline (fails loud, not silently)", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptMiss(state, NOW) };
    expect(() => applyAsrDeadlineExceeded(state, NOW)).toThrow(/before/i);
  });
});

describe("what each state permits — invalid preconditions throw rather than corrupt", () => {
  it("cannot attempt EMBED from a state that already sent one", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    expect(() => applyFailureResult(state, "EMBED", { kind: "forbidden" }, NOW)).toThrow(
      /cannot attempt EMBED/,
    );
  });

  it("cannot attempt THREAD before a transcript is resolved (chunkCount still null)", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    expect(() => applyThreadSuccess(state, "thread-1", NOW)).toThrow(/chunkCount is null/);
  });

  it("cannot attempt CHUNKS before the thread exists", () => {
    let state = claimedState();
    state = { ...state, ...applyEmbedSuccess(state, "msg-1", NOW) };
    state = { ...state, ...applyTranscriptFound(state, 2, NOW) };
    expect(() => applyChunkSuccess(state, 0, 2, NOW)).toThrow(/cannot attempt CHUNKS/);
  });

  it("BLOCKED_PERMISSION is a dead end for automatic resume — nextAction never proposes an attempt", () => {
    const state = claimedState({
      status: "BLOCKED_PERMISSION",
      failedPhase: "EMBED",
      lastErrorKind: "forbidden",
      lastErrorCode: 403,
    });
    expect(nextAction(state, NOW)).toEqual({ type: "blocked" });
  });

  it("a RETRYABLE row with a null failedPhase is an invariant violation — fails loud", () => {
    const state = claimedState({ status: "RETRYABLE", failedPhase: null, nextAttemptAt: NOW });
    expect(() => nextAction(state, new Date(NOW.getTime() + 1))).toThrow(/no failedPhase/);
  });
});

describe("nonce shape (Discord's documented 25-char ceiling)", () => {
  it("mintNonce produces exactly NONCE_LENGTH base36 characters", () => {
    const nonce = mintNonce();
    expect(nonce).toHaveLength(NONCE_LENGTH);
    expect(nonce).toMatch(/^[0-9a-z]+$/);
  });

  it("two mints never collide across a large sample", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) seen.add(mintNonce());
    expect(seen.size).toBe(2000);
  });

  it("buildChunkNonce stays under Discord's 25-char ceiling for realistic chunk counts", () => {
    const nonce = "a".repeat(NONCE_LENGTH);
    for (const index of [0, 1, 9, 35, 100, 1295]) {
      const chunkNonce = buildChunkNonce(nonce, index);
      expect(chunkNonce.length).toBeLessThanOrEqual(DISCORD_NONCE_MAX_LENGTH);
      expect(chunkNonce.startsWith(nonce)).toBe(true);
    }
  });

  it("buildChunkNonce THROWS rather than silently truncating if the ceiling would be exceeded", () => {
    const tooLong = "a".repeat(24); // 24 + even a 1-char index (25) is the edge...
    // ...so force an overflow with a base an index can't fit under:
    expect(() => buildChunkNonce(tooLong, 36 ** 5)).toThrow(/exceeds Discord/);
  });
});
