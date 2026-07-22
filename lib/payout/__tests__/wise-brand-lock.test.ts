/**
 * Tests for lib/payout/wise-brand-lock.ts — the per-brand Wise SPEND advisory lock
 * shared by the automatic batch worker and the manual Pay-Now route (spec 3.3, G5).
 *
 * prisma is not involved: these prove the helper's LOGIC (the KEY it derives, that it
 * issues exactly one transaction-scoped pg_advisory_xact_lock on a real tx, and that it
 * skips best-effort — warning once per key — on a lighter mock). They do NOT prove real
 * Postgres cross-process serialization; only a live two-connection DB exercises that
 * (see the CONCERNS in the delivery report).
 */
import { describe, it, expect, vi } from "vitest";
import { Prisma } from "@prisma/client";
import {
  wiseBrandSpendLockKey,
  acquireWiseBrandSpendLock,
} from "@/lib/payout/wise-brand-lock";

describe("wiseBrandSpendLockKey", () => {
  it("derives a stable, brand-scoped, distinctly-namespaced key", () => {
    // The EXACT format is load-bearing: the batch worker and the manual Pay-Now route
    // must derive the IDENTICAL key for the SAME brand (so they serialize), and the
    // `wise-brand-spend:` prefix keeps it distinct from the pay-cycle / VA-slot locks.
    expect(wiseBrandSpendLockKey("brand-1")).toBe("wise-brand-spend:brand-1");
    expect(wiseBrandSpendLockKey("b-9")).toBe("wise-brand-spend:b-9");
    expect(wiseBrandSpendLockKey("x")).toBe(wiseBrandSpendLockKey("x"));
    // Different brands → different keys (no cross-brand false serialization).
    expect(wiseBrandSpendLockKey("a")).not.toBe(wiseBrandSpendLockKey("b"));
  });
});

describe("acquireWiseBrandSpendLock", () => {
  it("issues exactly one pg_advisory_xact_lock bound to the brand-scoped key on a real tx", async () => {
    const executeRaw = vi.fn().mockResolvedValue(1);
    const tx = { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient;

    await acquireWiseBrandSpendLock(tx, "brand-1");

    expect(executeRaw).toHaveBeenCalledTimes(1);
    // xact-scoped (auto-released at COMMIT/ROLLBACK); the ONLY interpolated value is the
    // brand-scoped key (the `0` salt is literal).
    const sql = executeRaw.mock.calls[0][0] as Prisma.Sql;
    expect(sql.values).toEqual(["wise-brand-spend:brand-1"]);
    expect(sql.sql).toContain("pg_advisory_xact_lock");
    expect(sql.sql).toContain("hashtextextended");
  });

  it("skips best-effort (no throw) when the tx has no $executeRaw — and warns once per key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tx = { payment: { updateMany: vi.fn() } } as unknown as Prisma.TransactionClient;

    await expect(
      acquireWiseBrandSpendLock(tx, "skip-brand-unique-1"),
    ).resolves.toBeUndefined();
    // Second call for the SAME key must NOT re-warn (once-per-key dedupe).
    await acquireWiseBrandSpendLock(tx, "skip-brand-unique-1");

    const forThisKey = warn.mock.calls.filter((c) =>
      String(c[0]).includes("wise-brand-spend:skip-brand-unique-1"),
    );
    expect(forThisKey).toHaveLength(1);
    warn.mockRestore();
  });
});
