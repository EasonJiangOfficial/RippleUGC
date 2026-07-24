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
  freezeEscrowAccount,
  freezeEscrowAccountInTx,
  getEscrowAccountByBrandId,
  getEscrowAccountById,
  getOrCreateEscrowAccount,
  getOrCreateEscrowAccountInTx,
  unfreezeEscrowAccount,
} from "@/lib/escrow/account";
import { EscrowAccountNotFoundError } from "@/lib/escrow/errors";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

describe("getOrCreateEscrowAccount — lazy backfill (spec §2.6)", () => {
  it("creates a fresh ACTIVE, all-zero account on first call, LIVE by default (round 2, H11)", async () => {
    const account = await getOrCreateEscrowAccount("brand_1");
    expect(account.status).toBe("ACTIVE");
    expect(account.availableCents).toBe(0);
    expect(account.pendingCents).toBe(0);
    expect(account.reservedCents).toBe(0);
    expect(account.version).toBe(0);
    expect(account.currency).toBe("USD");
    expect(account.providerEnvironment).toBe("LIVE");
    expect(account.outstandingDebtCents).toBe(0);
  });

  it("round 2 (H11): accepts an explicit SANDBOX environment at creation", async () => {
    const account = await getOrCreateEscrowAccount("brand_1", "SANDBOX");
    expect(account.providerEnvironment).toBe("SANDBOX");
  });

  it("is idempotent — a second call for the same brand returns the SAME row, no duplicate", async () => {
    const first = await getOrCreateEscrowAccount("brand_1");
    const second = await getOrCreateEscrowAccount("brand_1");
    expect(second.id).toBe(first.id);
    expect(fp.accounts.size).toBe(1);
  });

  it("round 2 (M5): takes the brandId creation lock BEFORE reading/creating", async () => {
    const spy = vi.spyOn(fp.client, "$executeRaw");
    await getOrCreateEscrowAccount("brand_1");
    expect(spy).toHaveBeenCalled();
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

describe("freezeEscrowAccount / unfreezeEscrowAccount (round 2, M1)", () => {
  it("freezes an ACTIVE account and bumps version", async () => {
    const account = await getOrCreateEscrowAccount("brand_1");
    const frozen = await freezeEscrowAccount({ escrowAccountId: account.id, reason: "test" });
    expect(frozen.status).toBe("FROZEN");
    expect(frozen.version).toBe(account.version + 1);
  });

  it("freezing an already-FROZEN account is an idempotent no-op (no version bump)", async () => {
    const account = await getOrCreateEscrowAccount("brand_1");
    const first = await freezeEscrowAccount({ escrowAccountId: account.id });
    const second = await freezeEscrowAccount({ escrowAccountId: account.id });
    expect(second.status).toBe("FROZEN");
    expect(second.version).toBe(first.version);
  });

  it("unfreezes a FROZEN account and bumps version", async () => {
    const account = await getOrCreateEscrowAccount("brand_1");
    const frozen = await freezeEscrowAccount({ escrowAccountId: account.id });
    const unfrozen = await unfreezeEscrowAccount({ escrowAccountId: account.id });
    expect(unfrozen.status).toBe("ACTIVE");
    expect(unfrozen.version).toBe(frozen.version + 1);
  });

  it("unfreezing an already-ACTIVE account is an idempotent no-op", async () => {
    const account = await getOrCreateEscrowAccount("brand_1");
    const result = await unfreezeEscrowAccount({ escrowAccountId: account.id });
    expect(result.status).toBe("ACTIVE");
    expect(result.version).toBe(account.version);
  });

  it("throws EscrowAccountNotFoundError for a missing account", async () => {
    await expect(freezeEscrowAccountInTx(fp.tx, { escrowAccountId: "nope" })).rejects.toThrow(
      EscrowAccountNotFoundError,
    );
  });

  it("the freeze CAS is guarded by status='ACTIVE' — a concurrent status change is caught", async () => {
    const account = await getOrCreateEscrowAccount("brand_1");
    // Simulate the account already having moved to FROZEN out-of-band (a
    // stale in-hand `version` that has since changed status too) by forcing
    // a CAS that expects version=account.version but status='FROZEN' (not
    // ACTIVE, since freezeEscrowAccountInTx's WHERE always asserts ACTIVE).
    await fp.client.escrowAccount.updateMany({
      where: { id: account.id, version: account.version },
      data: { status: "FROZEN", version: { increment: 1 } },
    });
    // freezeEscrowAccountInTx re-reads fresh, sees FROZEN, and returns early
    // (idempotent no-op) rather than erroring — verifying the read-then-CAS
    // shape doesn't spuriously throw StaleEscrowVersionError on a LEGITIMATE
    // already-frozen state.
    const result = await freezeEscrowAccountInTx(fp.tx, { escrowAccountId: account.id });
    expect(result.status).toBe("FROZEN");
  });
});
