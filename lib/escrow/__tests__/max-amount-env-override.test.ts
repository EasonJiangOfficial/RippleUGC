/**
 * Round 3 (P0 suite #10/M8): MAX_ESCROW_AMOUNT_CENTS is read once at module
 * load from `process.env.MAX_ESCROW_AMOUNT_CENTS` (lib/escrow/tx.ts) — these
 * tests force a fresh module evaluation per case (`vi.resetModules` + a
 * dynamic `import()`) to prove the override actually takes effect, and that
 * a malformed override fails loudly at load time rather than silently
 * disabling the guard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// tx.ts imports `{ prisma }` from "@/lib/prisma" for unrelated reasons
// (PrismaTx type, advisory-lock helpers) — mock it so a fresh module
// evaluation never tries to construct a real PrismaClient.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const ORIGINAL_ENV = process.env.MAX_ESCROW_AMOUNT_CENTS;

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  if (ORIGINAL_ENV === undefined) delete process.env.MAX_ESCROW_AMOUNT_CENTS;
  else process.env.MAX_ESCROW_AMOUNT_CENTS = ORIGINAL_ENV;
  vi.resetModules();
});

describe("MAX_ESCROW_AMOUNT_CENTS — env override", () => {
  it("defaults to 50,000,000 cents ($500,000) with no override set", async () => {
    delete process.env.MAX_ESCROW_AMOUNT_CENTS;
    const { MAX_ESCROW_AMOUNT_CENTS } = await import("@/lib/escrow/tx");
    expect(MAX_ESCROW_AMOUNT_CENTS).toBe(50_000_000);
  });

  it("respects a valid positive-integer override", async () => {
    process.env.MAX_ESCROW_AMOUNT_CENTS = "1000000";
    const { MAX_ESCROW_AMOUNT_CENTS } = await import("@/lib/escrow/tx");
    expect(MAX_ESCROW_AMOUNT_CENTS).toBe(1_000_000);
  });

  it("throws at module load for a non-numeric override (fails loud, not silently disabled)", async () => {
    process.env.MAX_ESCROW_AMOUNT_CENTS = "not-a-number";
    await expect(import("@/lib/escrow/tx")).rejects.toThrow(
      /MAX_ESCROW_AMOUNT_CENTS env override must be a positive integer/,
    );
  });

  it("throws at module load for a non-positive override", async () => {
    process.env.MAX_ESCROW_AMOUNT_CENTS = "0";
    await expect(import("@/lib/escrow/tx")).rejects.toThrow(
      /MAX_ESCROW_AMOUNT_CENTS env override must be a positive integer/,
    );
  });

  it("throws at module load for a negative override", async () => {
    process.env.MAX_ESCROW_AMOUNT_CENTS = "-5";
    await expect(import("@/lib/escrow/tx")).rejects.toThrow(
      /MAX_ESCROW_AMOUNT_CENTS env override must be a positive integer/,
    );
  });
});
