/**
 * Tests for lib/creator-lifecycle-lock.ts — the per-creator lifecycle advisory
 * lock shared by the ultra brand-reassign tx and the account-delete tx (J8-1/2).
 *
 * prisma is MOCKED, so these prove the helper's LOGIC (the KEY it derives, that it
 * issues exactly one pg_advisory_xact_lock on a real tx, and that it skips
 * best-effort on a lighter mock). They do NOT prove real Postgres serialization —
 * that a second lifecycle tx actually blocks — which only a live two-connection
 * DB exercises. See the CONCERNS in the delivery report.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Prisma } from "@prisma/client";
import {
  creatorLifecycleLockKey,
  acquireCreatorLifecycleLock,
} from "@/lib/creator-lifecycle-lock";

describe("creatorLifecycleLockKey", () => {
  it("derives a stable, creator-scoped, distinctly-namespaced key", () => {
    // The EXACT format is load-bearing: reassign and user-delete must derive the
    // IDENTICAL key for the SAME creator id (so they serialize), and the
    // `creator-lifecycle:` prefix keeps it in a namespace distinct from the
    // pay-cycle / VA-slot advisory locks.
    expect(creatorLifecycleLockKey("creator-1")).toBe("creator-lifecycle:creator-1");
    expect(creatorLifecycleLockKey("user-9")).toBe("creator-lifecycle:user-9");
    // Same id → same key (the cross-path serialization invariant).
    expect(creatorLifecycleLockKey("x")).toBe(creatorLifecycleLockKey("x"));
    // Different ids → different keys (no cross-creator false serialization).
    expect(creatorLifecycleLockKey("a")).not.toBe(creatorLifecycleLockKey("b"));
  });
});

describe("acquireCreatorLifecycleLock", () => {
  it("issues exactly one pg_advisory_xact_lock bound to the creator-scoped key on a real tx", async () => {
    const executeRaw = vi.fn().mockResolvedValue(1);
    const tx = { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient;

    await acquireCreatorLifecycleLock(tx, "creator-1");

    expect(executeRaw).toHaveBeenCalledTimes(1);
    // The advisory lock is xact-scoped (auto-released at COMMIT/ROLLBACK) and the
    // ONLY interpolated value is the creator-scoped key (the `0` salt is literal).
    const sql = executeRaw.mock.calls[0][0] as Prisma.Sql;
    expect(sql.values).toEqual(["creator-lifecycle:creator-1"]);
    expect(sql.sql).toContain("pg_advisory_xact_lock");
    expect(sql.sql).toContain("hashtextextended");
  });

  it("skips best-effort (no throw) when the tx has no $executeRaw — and warns once per key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // A lighter unit mock without $executeRaw. Use a fresh key so the once-per-key
    // warn set isn't already primed by another test/process.
    const tx = { user: { delete: vi.fn() } } as unknown as Prisma.TransactionClient;

    await expect(
      acquireCreatorLifecycleLock(tx, "skip-key-unique-1"),
    ).resolves.toBeUndefined();
    // Second call for the SAME key must NOT re-warn (once-per-key dedupe).
    await acquireCreatorLifecycleLock(tx, "skip-key-unique-1");

    const forThisKey = warn.mock.calls.filter((c) =>
      String(c[0]).includes("creator-lifecycle:skip-key-unique-1"),
    );
    expect(forThisKey).toHaveLength(1);
    warn.mockRestore();
  });
});
