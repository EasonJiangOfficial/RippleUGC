/**
 * Tests for lib/alerts/record.ts — recordAlert + computeFingerprint.
 *
 * Hard contract under test:
 *   - NEVER throws (even if Prisma blows up).
 *   - Times out after 1.5 s.
 *   - Dedups on sha256(source:code).
 *   - Severity is max(existing, incoming) — never de-escalates.
 *   - Auto-reopens when existing.resolvedAt is set.
 *   - Applies redaction BEFORE handing context to Prisma.
 *   - Ring buffer caps at 5.
 *   - Does not overwrite entity refs with null when caller didn't supply them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    systemAlert: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

// Imports after vi.mock
import { recordAlert, computeFingerprint } from "../record";
import { ALERT_CODES, ALERT_SOURCES } from "../registry";

interface UpsertCall {
  where: { fingerprint: string };
  create: Record<string, unknown>;
  update: Record<string, unknown>;
}

function lastUpsertCall(): UpsertCall {
  const calls = prismaMock.systemAlert.upsert.mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1][0] as UpsertCall;
}

describe("computeFingerprint", () => {
  it("produces a deterministic sha256 for the same input", () => {
    const a = computeFingerprint("source-x", "CODE_Y");
    const b = computeFingerprint("source-x", "CODE_Y");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("produces different fingerprints for different source+code", () => {
    const a = computeFingerprint("source-x", "CODE_Y");
    const b = computeFingerprint("source-x", "CODE_Z");
    const c = computeFingerprint("source-w", "CODE_Y");
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    expect(b).not.toBe(c);
  });
});

describe("recordAlert", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetAllMocks();
    // Re-install default mocks after reset
    prismaMock.systemAlert.findUnique.mockResolvedValue(null);
    prismaMock.systemAlert.upsert.mockResolvedValue({ id: "alert-1" });
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it("happy path — calls findUnique then upsert with a create payload (no existing row)", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    expect(prismaMock.systemAlert.findUnique).toHaveBeenCalledTimes(1);
    expect(prismaMock.systemAlert.upsert).toHaveBeenCalledTimes(1);

    const call = lastUpsertCall();
    expect(call.where.fingerprint).toBe(
      computeFingerprint(ALERT_SOURCES.PUBLISH_POST, ALERT_CODES.PUBLISH_FAILED),
    );
    expect(call.create.severity).toBe("ERROR");
    expect(call.create.source).toBe(ALERT_SOURCES.PUBLISH_POST);
    expect(call.create.code).toBe(ALERT_CODES.PUBLISH_FAILED);
    expect(call.create.message).toBe("boom");
  });

  it("dedup — when an existing row matches, upsert's `update` payload increments occurrenceCount", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "ERROR",
      resolvedAt: null,
      recentOccurrences: null,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "second occurrence",
    });

    const call = lastUpsertCall();
    expect(call.update.occurrenceCount).toEqual({ increment: 1 });
    expect(call.update.message).toBe("second occurrence");
  });

  it("severity escalation — WARN existing + ERROR incoming → update has ERROR", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "WARN",
      resolvedAt: null,
      recentOccurrences: null,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "now an error",
    });

    expect(lastUpsertCall().update.severity).toBe("ERROR");
  });

  it("severity de-escalation BLOCKED — CRITICAL existing + INFO incoming → update keeps CRITICAL", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "CRITICAL",
      resolvedAt: null,
      recentOccurrences: null,
    });

    await recordAlert({
      severity: "INFO",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "trying to lower",
    });

    expect(lastUpsertCall().update.severity).toBe("CRITICAL");
  });

  it("severity escalation — INFO existing + WARN incoming → update has WARN", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "INFO",
      resolvedAt: null,
      recentOccurrences: null,
    });

    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "moving up",
    });

    expect(lastUpsertCall().update.severity).toBe("WARN");
  });

  it("severity same — update payload uses incoming severity (no-op effectively)", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "ERROR",
      resolvedAt: null,
      recentOccurrences: null,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "same",
    });

    expect(lastUpsertCall().update.severity).toBe("ERROR");
  });

  it("auto-reopen — existing.resolvedAt set → update payload nulls resolvedAt + increments reopenCount", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "ERROR",
      resolvedAt: new Date("2026-01-01T00:00:00Z"),
      recentOccurrences: null,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "fires again",
    });

    const call = lastUpsertCall();
    expect(call.update.resolvedAt).toBeNull();
    expect(call.update.resolvedBy).toBeNull();
    expect(call.update.reopenCount).toEqual({ increment: 1 });
  });

  it("no auto-reopen — existing was unresolved → update payload has no resolvedAt/reopenCount fields", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "ERROR",
      resolvedAt: null,
      recentOccurrences: null,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "still unresolved",
    });

    const call = lastUpsertCall();
    expect(call.update).not.toHaveProperty("resolvedAt");
    expect(call.update).not.toHaveProperty("resolvedBy");
    expect(call.update).not.toHaveProperty("reopenCount");
  });

  it("timeout — Prisma upsert > 1.5s → recordAlert returns void, logs to console.error, does NOT throw", async () => {
    vi.useFakeTimers();
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce(null);
    // Stall the upsert beyond the 1.5s timeout.
    prismaMock.systemAlert.upsert.mockReturnValueOnce(
      new Promise(() => {
        /* never resolves */
      }),
    );

    const promise = recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "slow",
    });

    // Advance past the timeout window.
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(promise).resolves.toBeUndefined();

    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    const logged = String(consoleErrorSpy.mock.calls[0][0]);
    expect(logged).toContain("[alerts] recordAlert dropped");
    expect(logged).toContain("timeout");

    vi.useRealTimers();
  });

  it("never throws even if Prisma rejects with an arbitrary error", async () => {
    prismaMock.systemAlert.findUnique.mockRejectedValueOnce(
      new Error("connection lost"),
    );

    await expect(
      recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.PUBLISH_POST,
        code: ALERT_CODES.PUBLISH_FAILED,
        message: "x",
      }),
    ).resolves.toBeUndefined();

    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it("never throws even if Prisma upsert rejects", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce(null);
    prismaMock.systemAlert.upsert.mockRejectedValueOnce(
      new Error("unique constraint"),
    );

    await expect(
      recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.PUBLISH_POST,
        code: ALERT_CODES.PUBLISH_FAILED,
        message: "x",
      }),
    ).resolves.toBeUndefined();
  });

  it("never throws when given non-Error error values", async () => {
    prismaMock.systemAlert.findUnique.mockRejectedValueOnce("string error");

    await expect(
      recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.PUBLISH_POST,
        code: ALERT_CODES.PUBLISH_FAILED,
        message: "x",
      }),
    ).resolves.toBeUndefined();
  });

  it("redacts context before passing to upsert — banned key value is [REDACTED]", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "leak",
      context: { accessToken: "real-token", postId: "p1" },
    });

    const call = lastUpsertCall();
    const ctx = call.create.context as Record<string, unknown>;
    expect(ctx.accessToken).toBe("[REDACTED]");
    expect(ctx.postId).toBe("p1");
  });

  it("redacts context before passing to upsert — banned value patterns scrubbed", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "leak",
      context: { responseBody: "got sk_live_abcdefghijklmnopqrstuvwx" },
    });

    const ctx = lastUpsertCall().create.context as Record<string, unknown>;
    expect(ctx.responseBody).toBe("[REDACTED]");
  });

  it("propagates contextTruncated=true when redaction clipped something", async () => {
    const big = "x".repeat(3_000); // > MAX_STRING_LEN (2048)
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "big",
      context: { blob: big },
    });

    expect(lastUpsertCall().create.contextTruncated).toBe(true);
  });

  it("contextTruncated=false on a small clean payload", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "small",
      context: { hello: "world" },
    });

    expect(lastUpsertCall().create.contextTruncated).toBe(false);
  });

  it("captures input.error into context.__error__ (redacted Error shape)", async () => {
    const err = new Error("inner exploded");
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "wrap",
      error: err,
      context: { postId: "p1" },
    });

    const ctx = lastUpsertCall().create.context as Record<string, unknown>;
    expect(ctx.postId).toBe("p1");
    const errorPayload = ctx.__error__ as Record<string, unknown>;
    expect(errorPayload.name).toBe("Error");
    expect(errorPayload.message).toBe("inner exploded");
    expect(typeof errorPayload.stack).toBe("string");
  });

  it("error.message containing a banned value pattern is redacted in context.__error__", async () => {
    const err = new Error("got sk_live_abcdefghijklmnopqrstuvwx from upstream");
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "wrapped error",
      error: err,
    });

    const ctx = lastUpsertCall().create.context as Record<string, unknown>;
    const errorPayload = ctx.__error__ as Record<string, unknown>;
    expect(errorPayload.message).toBe("[REDACTED]");
  });

  it("ring buffer — first occurrence creates a 1-entry ring", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce(null);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "first",
    });

    const create = lastUpsertCall().create;
    const ring = create.recentOccurrences as Array<{ at: string; excerpt: string }>;
    expect(ring).toHaveLength(1);
    expect(ring[0].excerpt).toBe("first");
    expect(typeof ring[0].at).toBe("string");
  });

  it("ring buffer — caps at 5 entries", async () => {
    const existingRing = [
      { at: "2026-01-05T00:00:00Z", excerpt: "e5" },
      { at: "2026-01-04T00:00:00Z", excerpt: "e4" },
      { at: "2026-01-03T00:00:00Z", excerpt: "e3" },
      { at: "2026-01-02T00:00:00Z", excerpt: "e2" },
      { at: "2026-01-01T00:00:00Z", excerpt: "e1" },
    ];
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "ERROR",
      resolvedAt: null,
      recentOccurrences: existingRing,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "newest",
    });

    const ring = lastUpsertCall().update.recentOccurrences as Array<{
      at: string;
      excerpt: string;
    }>;
    expect(ring).toHaveLength(5);
    expect(ring[0].excerpt).toBe("newest");
    expect(ring[4].excerpt).toBe("e2"); // oldest got dropped
  });

  it("ring buffer — filters out malformed legacy entries", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "ERROR",
      resolvedAt: null,
      recentOccurrences: [{ bogus: true }, null, { at: "2026-01-01", excerpt: "good" }],
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "fresh",
    });

    const ring = lastUpsertCall().update.recentOccurrences as Array<{
      at: string;
      excerpt: string;
    }>;
    // Newest + the one well-formed legacy entry survives.
    expect(ring).toHaveLength(2);
    expect(ring[0].excerpt).toBe("fresh");
    expect(ring[1].excerpt).toBe("good");
  });

  it("entity refs — supplied entityType/entityId land in update payload", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "ERROR",
      resolvedAt: null,
      recentOccurrences: null,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "x",
      entityType: "ScheduledPost",
      entityId: "post_123",
    });

    const update = lastUpsertCall().update;
    expect(update.entityType).toBe("ScheduledPost");
    expect(update.entityId).toBe("post_123");
  });

  it("entity refs — undefined entityType/entityId do NOT overwrite to null in update", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      severity: "ERROR",
      resolvedAt: null,
      recentOccurrences: null,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "x",
    });

    const update = lastUpsertCall().update;
    expect(update).not.toHaveProperty("entityType");
    expect(update).not.toHaveProperty("entityId");
  });

  it("entity refs — create payload always sets entityType/entityId to value or null", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce(null);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "x",
    });

    const create = lastUpsertCall().create;
    expect(create.entityType).toBeNull();
    expect(create.entityId).toBeNull();
  });

  it("message — clipped past 2048 chars with marker", async () => {
    const huge = "y".repeat(3_000);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: huge,
    });

    const create = lastUpsertCall().create;
    const msg = String(create.message);
    expect(msg.length).toBeLessThan(huge.length);
    expect(msg).toContain("chars clipped");
  });

  it("fingerprint matches computeFingerprint output for the same inputs", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.SCRAPE_CREATOR,
      code: ALERT_CODES.SCRAPE_FAILED,
      message: "x",
    });

    const expected = computeFingerprint(
      ALERT_SOURCES.SCRAPE_CREATOR,
      ALERT_CODES.SCRAPE_FAILED,
    );
    const findCall = prismaMock.systemAlert.findUnique.mock.calls[0][0] as {
      where: { fingerprint: string };
    };
    expect(findCall.where.fingerprint).toBe(expected);
    expect(lastUpsertCall().where.fingerprint).toBe(expected);
  });

  it("create payload sets `fingerprint` field too (matches where)", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "x",
    });
    const call = lastUpsertCall();
    expect(call.create.fingerprint).toBe(call.where.fingerprint);
  });
});
