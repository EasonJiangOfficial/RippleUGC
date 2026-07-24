import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "./fake-prisma";

const fake = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, prop) {
        return (fake.current as Record<string, unknown>)[prop as string];
      },
    },
  ),
}));

import {
  getEscrowAccountByBrandId,
  getEscrowAccountById,
  getOrCreateEscrowAccount,
  getOrCreateEscrowAccountInTx,
} from "@/lib/escrow/account";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

describe("getOrCreateEscrowAccount — lazy backfill (spec §2.6)", () => {
  it("creates a fresh ACTIVE, all-zero account on first call", async () => {
    const account = await getOrCreateEscrowAccount("brand_1");
    expect(account.status).toBe("ACTIVE");
    expect(account.availableCents).toBe(0);
    expect(account.pendingCents).toBe(0);
    expect(account.reservedCents).toBe(0);
    expect(account.version).toBe(0);
    expect(account.currency).toBe("USD");
  });

  it("is idempotent — a second call for the same brand returns the SAME row, no duplicate", async () => {
    const first = await getOrCreateEscrowAccount("brand_1");
    const second = await getOrCreateEscrowAccount("brand_1");
    expect(second.id).toBe(first.id);
    expect(fp.accounts.size).toBe(1);
  });

  it("race-safe: a concurrent create for the same brandId re-fetches instead of erroring", async () => {
    let hooked = false;
    // Not `.bind()` — our fake's methods close over their Maps (never use
    // `this`), and an unbound reference keeps full parameter-type inference
    // (`.bind()`'s return type loses it under this tsconfig's lib target).
    const originalFindUnique = fp.client.escrowAccount.findUnique;
    fp.client.escrowAccount.findUnique = (async (
      args: Parameters<typeof originalFindUnique>[0],
    ) => {
      const result = await originalFindUnique(args);
      if (!hooked && args.where.brandId === "brand_1" && result === null) {
        hooked = true;
        // A racing request creates the row first.
        await getOrCreateEscrowAccountInTx(fp.tx, "brand_1");
      }
      return result;
    }) as typeof originalFindUnique;

    const account = await getOrCreateEscrowAccountInTx(fp.tx, "brand_1");
    expect(account).toBeTruthy();
    expect(fp.accounts.size).toBe(1);
  });

  it("separate brands get separate accounts", async () => {
    const a = await getOrCreateEscrowAccount("brand_a");
    const b = await getOrCreateEscrowAccount("brand_b");
    expect(a.id).not.toBe(b.id);
    expect(fp.accounts.size).toBe(2);
  });
});

describe("getEscrowAccountByBrandId / getEscrowAccountById", () => {
  it("returns null when no account exists yet", async () => {
    expect(await getEscrowAccountByBrandId("nobody")).toBeNull();
  });

  it("finds an existing account by brandId or id", async () => {
    const created = await getOrCreateEscrowAccount("brand_1");
    const byBrand = await getEscrowAccountByBrandId("brand_1");
    const byId = await getEscrowAccountById(created.id);
    expect(byBrand?.id).toBe(created.id);
    expect(byId?.id).toBe(created.id);
  });
});
