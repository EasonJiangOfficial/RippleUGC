/**
 * Tests for lib/alerts/record.ts — recordAlert + computeFingerprint.
 *
 * Hard contract under test (codex-hardened):
 *   - NEVER throws (even if Prisma blows up).
 *   - Times out after 1.5 s.
 *   - Dedups on sha256(source:code).
 *   - Severity escalation, occurrenceCount increment, and auto-reopen are
 *     all decided ATOMICALLY in SQL via `prisma.$executeRaw` —
 *     `findUnique → upsert` two-step is gone (codex CRITICAL #5 + #6).
 *   - Applies redaction BEFORE handing context to Prisma.
 *   - Ring buffer caps at 5.
 *   - Does not overwrite entity refs with null when caller didn't supply
 *     them (via COALESCE in the ON CONFLICT clause).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock, throttleMock } = vi.hoisted(() => ({
  prismaMock: {
    systemAlert: {
      findUnique: vi.fn(),
    },
    $executeRaw: vi.fn(),
  },
  throttleMock: {
    shouldRecordAlert: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("../throttle", () => ({
  shouldRecordAlert: (...args: unknown[]) =>
    throttleMock.shouldRecordAlert(...args),
}));

// Imports after vi.mock
import { recordAlert, computeFingerprint, nextRingBuffer } from "../record";
import { ALERT_CODES, ALERT_SOURCES } from "../registry";

beforeEach(() => {
  vi.resetAllMocks();
  // Default: ring-buffer read returns no existing row.
  prismaMock.systemAlert.findUnique.mockResolvedValue(null);
  // Default: SQL upsert succeeds.
  prismaMock.$executeRaw.mockResolvedValue(1);
  // Default: throttle proceeds, no pending occurrences.
  throttleMock.shouldRecordAlert.mockResolvedValue({
    proceed: true,
    pendingIncrement: 0,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── computeFingerprint ─────────────────────────────────────────────────────

describe("computeFingerprint", () => {
  it("is deterministic for the same input", () => {
    const a = computeFingerprint("worker/foo", "ERR_X");
    const b = computeFingerprint("worker/foo", "ERR_X");
    expect(a).toBe(b);
  });

  it("differs between sources", () => {
    const a = computeFingerprint("worker/foo", "ERR_X");
    const b = computeFingerprint("worker/bar", "ERR_X");
    expect(a).not.toBe(b);
  });

  it("differs between codes", () => {
    const a = computeFingerprint("worker/foo", "ERR_X");
    const b = computeFingerprint("worker/foo", "ERR_Y");
    expect(a).not.toBe(b);
  });

  it("returns 64-char hex (sha256)", () => {
    const f = computeFingerprint("a", "b");
    expect(f).toMatch(/^[0-9a-f]{64}$/);
  });

  // ── Codex finding #3 — entity-scoped fingerprints ───────────────────────
  it("includes entityType+entityId when both are provided", () => {
    const withEntity = computeFingerprint("s", "c", "ServiceHeartbeat", "trend-enrich");
    const withoutEntity = computeFingerprint("s", "c");
    expect(withEntity).not.toBe(withoutEntity);
  });

  it("falls back to the legacy shape when entityType/entityId are missing", () => {
    const baseline = computeFingerprint("s", "c");
    expect(computeFingerprint("s", "c", undefined, undefined)).toBe(baseline);
    expect(computeFingerprint("s", "c", null, null)).toBe(baseline);
    // Either-or also degrades to legacy — we only fold both when both are present.
    expect(computeFingerprint("s", "c", "TypeOnly", null)).toBe(baseline);
    expect(computeFingerprint("s", "c", null, "idOnly")).toBe(baseline);
  });

  it("differs across entityIds for the same source:code (heartbeat-staleness use case)", () => {
    const a = computeFingerprint("cron/alert-cleanup", "WORKER_STALLED", "ServiceHeartbeat", "trend-enrich");
    const b = computeFingerprint("cron/alert-cleanup", "WORKER_STALLED", "ServiceHeartbeat", "popular-creator-enrich");
    expect(a).not.toBe(b);
  });

  // ── Inc 9 (Codex MED) — Ultra legacy-sub cancel failures must be per-user ──
  it("Ultra legacy-sub cancel failures for different creators do NOT collide", () => {
    const userA = computeFingerprint(
      ALERT_SOURCES.API_STRIPE_WEBHOOK,
      ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED,
      "user",
      "creator-A",
    );
    const userB = computeFingerprint(
      ALERT_SOURCES.API_STRIPE_WEBHOOK,
      ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED,
      "user",
      "creator-B",
    );
    // Per-user fingerprints → two stuck creators produce two distinct alert
    // rows instead of the later one dedupe-overwriting the earlier.
    expect(userA).not.toBe(userB);
    // Without the entity refs they WOULD collapse onto one source:code row —
    // proving the entityType/entityId scoping is what prevents the overwrite.
    const legacyShared = computeFingerprint(
      ALERT_SOURCES.API_STRIPE_WEBHOOK,
      ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED,
    );
    expect(
      computeFingerprint(
        ALERT_SOURCES.API_STRIPE_WEBHOOK,
        ALERT_CODES.STRIPE_WEBHOOK_HANDLER_FAILED,
        undefined,
        undefined,
      ),
    ).toBe(legacyShared);
    expect(userA).not.toBe(legacyShared);
  });
});

// ─── nextRingBuffer (pure helper) ───────────────────────────────────────────

describe("nextRingBuffer", () => {
  it("starts with [newEntry] when existing is null", () => {
    const out = nextRingBuffer(null, { at: "t1", excerpt: "msg" });
    expect(out).toEqual([{ at: "t1", excerpt: "msg" }]);
  });

  it("prepends new entry then keeps the previous", () => {
    const existing = [{ at: "t0", excerpt: "old" }];
    const out = nextRingBuffer(existing, { at: "t1", excerpt: "new" });
    expect(out).toEqual([
      { at: "t1", excerpt: "new" },
      { at: "t0", excerpt: "old" },
    ]);
  });

  it("caps at 5 entries (drops oldest)", () => {
    const existing = Array.from({ length: 5 }, (_, i) => ({
      at: `t${i}`,
      excerpt: `e${i}`,
    }));
    const out = nextRingBuffer(existing, { at: "tnew", excerpt: "new" });
    expect(out.length).toBe(5);
    expect(out[0].at).toBe("tnew");
    expect(out[4].at).toBe("t3");
  });

  it("ignores non-array `existing` (defensive against Prisma JSON deserialization)", () => {
    const out = nextRingBuffer("not an array" as unknown, { at: "t1", excerpt: "new" });
    expect(out).toEqual([{ at: "t1", excerpt: "new" }]);
  });

  it("filters out malformed entries in existing buffer", () => {
    const existing = [
      { at: "t0", excerpt: "good" },
      { at: 123, excerpt: "bad" } as unknown,
      "not an object" as unknown,
    ];
    const out = nextRingBuffer(existing, { at: "tnew", excerpt: "new" });
    expect(out).toEqual([
      { at: "tnew", excerpt: "new" },
      { at: "t0", excerpt: "good" },
    ]);
  });
});

// ─── recordAlert — happy path ───────────────────────────────────────────────

describe("recordAlert — happy path", () => {
  it("issues ONE $executeRaw call with severity / source / code / fingerprint", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
    // $executeRaw is a tagged-template call; first arg is the strings array,
    // the rest are interpolated values. We assert the values contain what
    // we expect.
    const call = prismaMock.$executeRaw.mock.calls[0];
    const values = call.slice(1).map((v: unknown) => (v instanceof Date ? v.toISOString() : v));
    expect(values).toContain("ERROR");
    expect(values).toContain(ALERT_SOURCES.PUBLISH_POST);
    expect(values).toContain(ALERT_CODES.PUBLISH_FAILED);
  });

  it("computes a sha256 fingerprint from source:code and passes it", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    const expectedFp = computeFingerprint(
      ALERT_SOURCES.PUBLISH_POST,
      ALERT_CODES.PUBLISH_FAILED,
    );
    const values = prismaMock.$executeRaw.mock.calls[0].slice(1);
    expect(values).toContain(expectedFp);
  });

  it("reads existing ring buffer via findUnique BEFORE the upsert", async () => {
    const callOrder: string[] = [];
    prismaMock.systemAlert.findUnique.mockImplementation(async () => {
      callOrder.push("findUnique");
      return null;
    });
    prismaMock.$executeRaw.mockImplementation(async () => {
      callOrder.push("executeRaw");
      return 1;
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    expect(callOrder).toEqual(["findUnique", "executeRaw"]);
  });

  it("merges existing ring buffer with new entry up to 5 max", async () => {
    const existing = Array.from({ length: 4 }, (_, i) => ({
      at: `t${i}`,
      excerpt: `e${i}`,
    }));
    prismaMock.systemAlert.findUnique.mockResolvedValueOnce({
      recentOccurrences: existing,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "fresh",
    });

    const values = prismaMock.$executeRaw.mock.calls[0].slice(1);
    // The JSON-stringified buffer is a JSON array literal — distinguish it
    // from the raw `message` string (which also contains "fresh").
    const bufferJson = values.find(
      (v: unknown) =>
        typeof v === "string" &&
        v.trimStart().startsWith("[") &&
        v.includes("fresh"),
    ) as string | undefined;
    expect(bufferJson).toBeDefined();
    const parsed = JSON.parse(bufferJson!) as Array<{ at: string; excerpt: string }>;
    expect(parsed.length).toBe(5);
    expect(parsed[0].excerpt).toBe("fresh");
    expect(parsed[4].excerpt).toBe("e3");
  });
});

// ─── recordAlert — context redaction ────────────────────────────────────────

describe("recordAlert — context redaction", () => {
  it("redacts banned keys before writing", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
      context: { access_token: "sensitive", okField: "ok" },
    });

    const values = prismaMock.$executeRaw.mock.calls[0].slice(1);
    const contextJson = values.find(
      (v: unknown) => typeof v === "string" && v.includes("[REDACTED]"),
    ) as string;
    expect(contextJson).toContain("[REDACTED]");
    expect(contextJson).not.toContain("sensitive");
    expect(contextJson).toContain("ok");
  });

  it("captures `error` into context under __error__", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
      error: new Error("the original"),
    });

    const values = prismaMock.$executeRaw.mock.calls[0].slice(1);
    const contextJson = values.find(
      (v: unknown) => typeof v === "string" && v.includes("__error__"),
    ) as string;
    expect(contextJson).toContain("__error__");
    expect(contextJson).toContain("the original");
  });

  it("propagates contextTruncated when redactor clipped the payload", async () => {
    // Build an object with > MAX_KEYS_PER_OBJECT keys to trigger truncation.
    const huge: Record<string, string> = {};
    for (let i = 0; i < 60; i++) huge[`k${i}`] = "v";

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
      context: huge,
    });

    const values = prismaMock.$executeRaw.mock.calls[0].slice(1);
    // `contextTruncated` is one of the interpolated values (boolean true).
    expect(values).toContain(true);
  });
});

// ─── recordAlert — failure modes (never throws) ─────────────────────────────

describe("recordAlert — failure modes", () => {
  it("never throws when $executeRaw rejects", async () => {
    prismaMock.$executeRaw.mockRejectedValueOnce(new Error("db is on fire"));
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.PUBLISH_POST,
        code: ALERT_CODES.PUBLISH_FAILED,
        message: "boom",
      }),
    ).resolves.toBeUndefined();

    expect(consoleErr).toHaveBeenCalled();
    consoleErr.mockRestore();
  });

  it("never throws when findUnique rejects (codex #4 — buffer read isolated)", async () => {
    prismaMock.systemAlert.findUnique.mockRejectedValueOnce(new Error("read failed"));
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.PUBLISH_POST,
        code: ALERT_CODES.PUBLISH_FAILED,
        message: "boom",
      }),
    ).resolves.toBeUndefined();

    // The buffer-read failure must NOT poison the atomic UPSERT — the alert
    // still lands in the DB even when the optional buffer lookup times out.
    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
    expect(consoleWarn).toHaveBeenCalled();
    consoleWarn.mockRestore();
  });

  it("times out after ~1.5 s if $executeRaw hangs", async () => {
    vi.useFakeTimers();
    prismaMock.systemAlert.findUnique.mockResolvedValue(null);
    // Hang forever.
    prismaMock.$executeRaw.mockImplementation(() => new Promise(() => {}));
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});

    const promise = recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    await vi.advanceTimersByTimeAsync(2_000);
    await expect(promise).resolves.toBeUndefined();
    expect(consoleErr).toHaveBeenCalled();
    consoleErr.mockRestore();
  });

  it("never throws when redactor returns wrapper envelope", async () => {
    const bigContext: Record<string, string> = {};
    for (let i = 0; i < 1_000; i++) {
      bigContext[`k${i}`] = "x".repeat(100);
    }
    await expect(
      recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.PUBLISH_POST,
        code: ALERT_CODES.PUBLISH_FAILED,
        message: "boom",
        context: bigContext,
      }),
    ).resolves.toBeUndefined();
    // Still wrote (contextTruncated=true).
    expect(prismaMock.$executeRaw).toHaveBeenCalled();
  });
});

// ─── recordAlert — entity refs ──────────────────────────────────────────────

describe("recordAlert — entity references", () => {
  it("passes entityType + entityId to the SQL when supplied", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
      entityType: "ScheduledPost",
      entityId: "post_abc123",
    });

    const values = prismaMock.$executeRaw.mock.calls[0].slice(1);
    expect(values).toContain("ScheduledPost");
    expect(values).toContain("post_abc123");
  });

  it("passes nulls when entity refs absent (SQL COALESCE preserves existing)", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    const values = prismaMock.$executeRaw.mock.calls[0].slice(1);
    // entityType + entityId should appear among the interpolated values as
    // nulls (one for each). With pendingIncrement now also interpolated, we
    // assert the count of nulls rather than positional last-2.
    const nulls = values.filter((v: unknown) => v === null);
    expect(nulls.length).toBeGreaterThanOrEqual(2);
  });
});

// ─── recordAlert — atomic SQL shape ─────────────────────────────────────────

describe("recordAlert — atomic SQL shape", () => {
  it("includes ON CONFLICT clause with severity CASE max() — no findUnique-based escalation", async () => {
    await recordAlert({
      severity: "INFO",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    const strings = prismaMock.$executeRaw.mock.calls[0][0] as { join?: (sep: string) => string };
    const joined =
      Array.isArray(strings) && typeof (strings as unknown as { join: typeof Array.prototype.join }).join === "function"
        ? (strings as unknown as string[]).join("")
        : String(strings);
    expect(joined).toContain('ON CONFLICT ("fingerprint")');
    // The severity escalation uses CASE expressions on existing vs incoming
    // — not a pre-computed value from a stale findUnique read.
    expect(joined).toContain("CASE");
    expect(joined).toContain("'CRITICAL'");
    expect(joined).toContain("'ERROR'");
    expect(joined).toContain("'WARN'");
  });

  it("ON CONFLICT clause clears resolvedAt and increments reopenCount via CASE", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    const strings = prismaMock.$executeRaw.mock.calls[0][0] as string[];
    const joined = Array.isArray(strings) ? strings.join("") : String(strings);
    expect(joined).toContain('"resolvedAt"');
    expect(joined).toContain('"reopenCount"');
    expect(joined).toContain('"SystemAlert"."resolvedAt" IS NOT NULL');
    // On reopen, the digest marker is cleared so the fresh incident re-notifies.
    expect(joined).toContain('"lastDigestedAt"');
  });

  it("ON CONFLICT clause uses COALESCE on entity refs (preserves existing pointer)", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    const strings = prismaMock.$executeRaw.mock.calls[0][0] as string[];
    const joined = Array.isArray(strings) ? strings.join("") : String(strings);
    expect(joined).toContain("COALESCE(EXCLUDED.\"entityType\"");
    expect(joined).toContain("COALESCE(EXCLUDED.\"entityId\"");
  });
});

// ─── recordAlert — message clipping ─────────────────────────────────────────

describe("recordAlert — message clipping", () => {
  it("clips messages longer than 2 KB before writing", async () => {
    const huge = "x".repeat(5_000);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: huge,
    });

    const values = prismaMock.$executeRaw.mock.calls[0].slice(1);
    const messageArg = values.find(
      (v: unknown) => typeof v === "string" && v.startsWith("x"),
    ) as string;
    expect(messageArg.length).toBeLessThanOrEqual(2_500); // 2 KB + ellipsis marker
    expect(messageArg).toContain("chars clipped");
  });
});

// ─── recordAlert — distributed throttle integration ────────────────────────

describe("recordAlert — throttle integration (#17)", () => {
  it("checks the throttle BEFORE issuing the SQL UPSERT", async () => {
    const order: string[] = [];
    throttleMock.shouldRecordAlert.mockImplementation(async () => {
      order.push("throttle");
      return { proceed: true, pendingIncrement: 0 };
    });
    prismaMock.systemAlert.findUnique.mockImplementation(async () => {
      order.push("findUnique");
      return null;
    });
    prismaMock.$executeRaw.mockImplementation(async () => {
      order.push("executeRaw");
      return 1;
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    expect(order[0]).toBe("throttle");
    expect(order).toContain("executeRaw");
  });

  it("skips the SQL UPSERT when throttle returns proceed=false", async () => {
    throttleMock.shouldRecordAlert.mockResolvedValueOnce({
      proceed: false,
      pendingIncrement: 0,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    expect(prismaMock.$executeRaw).not.toHaveBeenCalled();
    expect(prismaMock.systemAlert.findUnique).not.toHaveBeenCalled();
  });

  it("folds pendingIncrement into the occurrenceCount increment expression", async () => {
    throttleMock.shouldRecordAlert.mockResolvedValueOnce({
      proceed: true,
      pendingIncrement: 7,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
    const call = prismaMock.$executeRaw.mock.calls[0];
    const values = call.slice(1);
    // pendingIncrement=7 is passed as a $executeRaw interpolated value
    // (parameterized — Prisma converts it to a bound parameter).
    expect(values).toContain(7);
  });

  it("emits the `+ 1 + ${pendingIncrement}` shape in the SQL string", async () => {
    throttleMock.shouldRecordAlert.mockResolvedValueOnce({
      proceed: true,
      pendingIncrement: 3,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    const strings = prismaMock.$executeRaw.mock.calls[0][0] as string[];
    const joined = Array.isArray(strings) ? strings.join("") : String(strings);
    // The SQL fragment splits on the interpolation, so we look for both
    // halves bracketing the inserted parameter.
    expect(joined).toContain('"occurrenceCount" + 1 +');
  });

  it("passes the fingerprint to shouldRecordAlert (not source/code raw)", async () => {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    const expectedFp = computeFingerprint(
      ALERT_SOURCES.PUBLISH_POST,
      ALERT_CODES.PUBLISH_FAILED,
    );
    expect(throttleMock.shouldRecordAlert).toHaveBeenCalledWith(expectedFp);
  });

  it("clamps a negative pendingIncrement to 0 (defensive)", async () => {
    throttleMock.shouldRecordAlert.mockResolvedValueOnce({
      proceed: true,
      pendingIncrement: -5,
    });

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: "boom",
    });

    const values = prismaMock.$executeRaw.mock.calls[0].slice(1);
    // The clamped value (0) is interpolated — never the negative input.
    expect(values).toContain(0);
    expect(values).not.toContain(-5);
  });
});

describe("recordAlert — message redaction (2026-10-23 ffprobe log incident)", () => {
  it("stores the alert message with presigned-URL credentials stripped", async () => {
    const presigned =
      "https://b.s3.us-east-1.amazonaws.com/u/v.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
      "&X-Amz-Credential=AKIAABCDEFGHIJKLMNOP%2F20261023%2Fus-east-1%2Fs3%2Faws4_request" +
      "&X-Amz-Signature=" + "ab".repeat(32);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.PUBLISH_POST,
      code: ALERT_CODES.PUBLISH_FAILED,
      message: `Command failed: ffprobe -v error ${presigned}`,
    });
    const stored = JSON.stringify(prismaMock.$executeRaw.mock.calls[0].slice(1));
    expect(stored).toContain("https://b.s3.us-east-1.amazonaws.com/u/v.mp4?[redacted]");
    expect(stored).not.toContain("X-Amz-Credential");
    expect(stored).not.toContain("X-Amz-Signature");
    expect(stored).not.toContain("AKIAABCDEFGHIJKLMNOP");
  });
});
