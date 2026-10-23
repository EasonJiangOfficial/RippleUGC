/**
 * channelBlockFor — which refusals stop a whole ORG feed (community inspo
 * channel, D3) rather than one delivery. Pure; fed the real patches
 * applyFailureResult produces.
 */
import { describe, it, expect } from "vitest";
import {
  applyFailureResult,
  channelBlockFor,
  CHANNEL_REFUSED_BLOCK_REASON,
  type DeliveryState,
  type DeliveryPhase,
  type PhaseFailure,
} from "@/lib/discord/trending/deliver";

const NOW = new Date("2026-10-22T15:00:00.000Z");

function stateFor(phase: DeliveryPhase): DeliveryState {
  const base: DeliveryState = {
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
  };
  if (phase === "EMBED") return base;
  if (phase === "THREAD") return { ...base, status: "EMBED_SENT", discordMessageId: "m1", chunkCount: 2 };
  return { ...base, status: "THREAD_CREATED", discordMessageId: "m1", threadId: "m1", chunkCount: 2 };
}

function blockFor(phase: DeliveryPhase, failure: PhaseFailure) {
  return channelBlockFor(applyFailureResult(stateFor(phase), phase, failure, NOW).delivery, NOW);
}

describe("channelBlockFor", () => {
  it.each(["EMBED", "THREAD", "CHUNKS"] as const)("a 403 on %s stops the channel (code 403)", (phase) => {
    expect(blockFor(phase, { kind: "forbidden" })).toEqual({
      blockedAt: NOW,
      blockedReason: CHANNEL_REFUSED_BLOCK_REASON,
      blockedCode: 403,
    });
  });

  it("a 404 on the EMBED stops the channel: the channel itself is gone", () => {
    expect(blockFor("EMBED", { kind: "not_found" })?.blockedCode).toBe(404);
  });

  it.each(["THREAD", "CHUNKS"] as const)(
    "a 404 on %s does NOT: one message or thread is gone, the channel keeps posting",
    (phase) => {
      expect(blockFor(phase, { kind: "not_found" })).toBeNull();
    },
  );

  it("never for a retryable or ambiguous outcome, nor for a 401 (that has its own breaker)", () => {
    expect(blockFor("EMBED", { kind: "rate_limited", retryAfterMs: 1000 })).toBeNull();
    expect(blockFor("EMBED", { kind: "server_error", code: 500 })).toBeNull();
    expect(blockFor("EMBED", { kind: "ambiguous" })).toBeNull();
    expect(blockFor("EMBED", { kind: "unauthorized" })).toBeNull();
  });
});
