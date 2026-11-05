/**
 * lib/db/__tests__/tx-conflict.test.ts — codex-711 finding #1 detector.
 *
 * `isRetryableTxConflict` gates a DESTRUCTIVE recovery (it deletes the
 * pre-created Video to free the dedupe marker), so it must fire for a genuine
 * Postgres deadlock / serialization abort and NEVER for anything else — a
 * false positive would delete a Video that should have stayed a held import.
 */
import { describe, it, expect } from "vitest";
import {
  isRetryableTxConflict,
  retryOnceOnTxConflict,
  RetryTxSignal,
  TxConflictAfterRetry,
} from "@/lib/db/tx-conflict";

describe("isRetryableTxConflict — fires for a retryable tx-conflict", () => {
  it("Prisma P2034 (interactive-transaction write conflict / deadlock) → true", () => {
    // The shape Prisma actually throws from a deadlocked $transaction.
    const err = Object.assign(
      new Error(
        "Transaction failed due to a write conflict or a deadlock. Please retry your transaction.",
      ),
      { code: "P2034", clientVersion: "5.x" },
    );
    expect(isRetryableTxConflict(err)).toBe(true);
  });

  it("raw Postgres 40P01 (deadlock_detected) on top-level code → true", () => {
    expect(isRetryableTxConflict(Object.assign(new Error("deadlock"), { code: "40P01" }))).toBe(true);
  });

  it("raw Postgres 40001 (serialization_failure) on top-level code → true", () => {
    expect(isRetryableTxConflict(Object.assign(new Error("could not serialize"), { code: "40001" }))).toBe(true);
  });

  it("SQLSTATE nested under meta.code → true (driver-variant surfacing)", () => {
    expect(isRetryableTxConflict({ code: "P2010", meta: { code: "40P01" } })).toBe(true);
    expect(isRetryableTxConflict({ meta: { code: "40001" } })).toBe(true);
  });
});

describe("isRetryableTxConflict — STRICT: never a false positive", () => {
  it("the attach's own AttachAbort sentinel → false (a hold, not a deadlock)", () => {
    const abort = Object.assign(new Error("ready-attach aborted: attach-conflict"), {
      name: "AttachAbort",
    });
    expect(isRetryableTxConflict(abort)).toBe(false);
  });

  it("P2002 unique violation (the dedupe race) → false — must NOT delete the Video", () => {
    const p2002 = Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
      meta: { target: ["userId", "driveFileId"] },
    });
    expect(isRetryableTxConflict(p2002)).toBe(false);
  });

  it("a garden-variety runtime error (no code) → false", () => {
    expect(isRetryableTxConflict(new Error("boom"))).toBe(false);
    expect(isRetryableTxConflict(new TypeError("cannot read x of undefined"))).toBe(false);
  });

  it("a lookalike SQLSTATE that is NOT deadlock/serialization → false", () => {
    // 40002 (transaction_integrity_constraint_violation) is NOT retryable.
    expect(isRetryableTxConflict({ code: "40002" })).toBe(false);
    // 23505 (unique_violation) is a permanent conflict.
    expect(isRetryableTxConflict({ code: "23505" })).toBe(false);
  });

  it("non-object / nullish inputs → false", () => {
    expect(isRetryableTxConflict(null)).toBe(false);
    expect(isRetryableTxConflict(undefined)).toBe(false);
    expect(isRetryableTxConflict("P2034")).toBe(false); // a bare string, not an error object
    expect(isRetryableTxConflict(42)).toBe(false);
    expect(isRetryableTxConflict({ code: 40001 })).toBe(false); // numeric code, not the SQLSTATE string
  });
});

describe("retryOnceOnTxConflict", () => {
  const conflict = (code: string, meta?: object) => Object.assign(new Error(code), { code, meta });

  it("retries ONCE on P2034, on P2010 wrapping a raw 40P01 / 40001, and on RetryTxSignal", async () => {
    for (const first of [conflict("P2034"), conflict("P2010", { code: "40P01" }), conflict("P2010", { code: "40001" }), new RetryTxSignal()]) {
      let calls = 0;
      const out = await retryOnceOnTxConflict(async () => {
        calls++;
        if (calls === 1) throw first;
        return "ok";
      });
      expect(out).toBe("ok");
      expect(calls).toBe(2);
    }
  });

  it("a second conflict throws TxConflictAfterRetry (never a third attempt)", async () => {
    let calls = 0;
    await expect(
      retryOnceOnTxConflict(async () => {
        calls++;
        throw conflict("P2034");
      }),
    ).rejects.toBeInstanceOf(TxConflictAfterRetry);
    expect(calls).toBe(2);
  });

  it("any other error propagates at once, never retried", async () => {
    let calls = 0;
    await expect(
      retryOnceOnTxConflict(async () => {
        calls++;
        throw conflict("P2002");
      }),
    ).rejects.toMatchObject({ code: "P2002" });
    expect(calls).toBe(1);
  });
});
