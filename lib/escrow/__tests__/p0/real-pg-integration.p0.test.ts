/**
 * Escrow P0 verification suite — real-Postgres-shaped tests (M5 race
 * recovery, C3/H6 cascade-delete guards).
 *
 * DOCKER STATUS: unavailable in this environment (`docker info` ->
 * "command not found"). Per the build brief, both tests below are
 * implemented as the best-effort FAKE approximation and are marked
 * `// REQUIRES-REAL-PG` at every point where the fake cannot honestly
 * exercise the real-Postgres semantics (25P02 transaction-abort, actual FK
 * constraint enforcement). Re-run against an ephemeral Postgres container
 * before trusting these as final proof of the real-Postgres behavior.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "../fake-prisma";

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

import { getOrCreateEscrowAccountInTx, getOrCreateEscrowAccount } from "@/lib/escrow/account";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

// ─── P0 #13 (M5): concurrent getOrCreateEscrowAccount — loser recovers ────
describe("P0 #13 (M5): concurrent getOrCreateEscrowAccount for the SAME brandId never double-creates", () => {
  it(
    "REQUIRES-REAL-PG for the 25P02-abort claim: two interleaved calls for the same brandId " +
      "both resolve to the SAME account row (fake approximation of the real-Postgres race)",
    async () => {
      // Interleaving hook (same technique as ledger.test.ts's concurrent-
      // posting case): force racer B's WHOLE getOrCreateEscrowAccountInTx to
      // run to completion from inside racer A's first read, so A's own
      // .create() attempt collides with a row B already committed — this is
      // the exact P2002-on-create shape the M5 fix's catch/re-fetch handles.
      let hooked = false;
      const originalFindUnique = fp.client.escrowAccount.findUnique;
      fp.client.escrowAccount.findUnique = (async (
        args: Parameters<typeof originalFindUnique>[0],
      ) => {
        const result = await originalFindUnique(args);
        if (!hooked && args.where.brandId === "brand_race") {
          hooked = true;
          await getOrCreateEscrowAccountInTx(fp.tx, "brand_race");
        }
        return result;
      }) as typeof originalFindUnique;

      const racerA = await getOrCreateEscrowAccountInTx(fp.tx, "brand_race");

      // REQUIRES-REAL-PG: on real Postgres, racer B's unique-constraint
      // violation would abort the ENTIRE surrounding transaction (25P02) —
      // this fake's per-call try/catch cannot reproduce that abort, only the
      // "does the catch-then-refetch return the SAME row" half. The
      // acquireEscrowAccountCreationLock (lib/escrow/tx.ts) taken FIRST is
      // the fix's PRIMARY guard specifically so this path is unreachable in
      // production; this fake's $executeRaw is a no-op (single-process, no
      // real lock to serialize against), so the interleaving above forces
      // the defense-in-depth catch/re-fetch path directly.
      expect(fp.accounts.size).toBe(1); // exactly one account ever created
      const onlyAccount = [...fp.accounts.values()][0];
      expect(racerA.id).toBe(onlyAccount.id);
    },
  );

  it("stand-alone getOrCreateEscrowAccount is idempotent for repeat calls (no interleaving)", async () => {
    const first = await getOrCreateEscrowAccount("brand_idempotent");
    const second = await getOrCreateEscrowAccount("brand_idempotent");
    expect(second.id).toBe(first.id);
    expect(fp.accounts.size).toBe(1);
  });
});

// ─── P0 #14 (C3, H6): cascade-delete guards ────────────────────────────────
describe("P0 #14 (C3, H6): a User/Campaign/PayCycle delete must never vaporize the escrow ledger", () => {
  const schemaPath = join(__dirname, "../../../../prisma/schema.prisma");
  const schema = readFileSync(schemaPath, "utf8");

  /**
   * The relation line for `<model>.<field>`, matched by MODEL and FIELD NAME.
   *
   * WARNING: this used to match a literal like "brand        User", pinning the
   * column alignment `prisma format` happens to produce. Adding an unrelated
   * field anywhere in the schema re-aligns that column and the guard threw
   * "relation line not found" - a cascade-delete safety check failing over
   * whitespace, which reads like a money bug and is not one.
   *
   * Scoping to the model is also what these assertions always MEANT: `brand`
   * and `account` appear on several models, and a whitespace-free match without
   * a model would silently assert against the wrong one.
   */
  function relationLine(model: string, field: string): string {
    const modelStart = schema.indexOf(`model ${model} {`);
    if (modelStart === -1) throw new Error(`model not found: ${model}`);
    const body = schema.slice(modelStart, schema.indexOf("\n}", modelStart));
    const re = new RegExp(`^\\s*${field}\\s+\\S+\\s+.*@relation`, "m");
    const match = body.split("\n").find((l) => re.test(l));
    if (!match) throw new Error(`relation line not found for ${model}.${field}`);
    return match;
  }

  it("EscrowAccount.brand (-> User) is RESTRICT, not CASCADE — a brand delete can never vaporize the account", () => {
    expect(relationLine("EscrowAccount", "brand")).toMatch(/onDelete:\s*Restrict/);
  });

  it("EscrowLedgerEntry.account (-> EscrowAccount) is RESTRICT — the immutable ledger survives an account delete", () => {
    expect(relationLine("EscrowLedgerEntry", "account")).toMatch(
      /onDelete:\s*Restrict/,
    );
  });

  it("EscrowReservation.account AND .payCycle are BOTH RESTRICT — a Campaign/PayCycle delete cannot strand reservedCents by deleting the hold", () => {
    expect(relationLine("EscrowReservation", "account")).toMatch(/onDelete:\s*Restrict/);
    expect(relationLine("EscrowReservation", "payCycle")).toMatch(/onDelete:\s*Restrict/);
  });

  it("EscrowBrandDebt.account is RESTRICT — the audit trail for a clawback survives an account delete", () => {
    // EscrowBrandDebt's relation line is the one under "model EscrowBrandDebt"
    // (disambiguate from EscrowAccount's own `account` usages elsewhere).
    const debtModelStart = schema.indexOf("model EscrowBrandDebt");
    const nextModelStart = schema.indexOf("\nmodel ", debtModelStart + 1);
    const debtBlock = schema.slice(debtModelStart, nextModelStart === -1 ? undefined : nextModelStart);
    expect(debtBlock).toMatch(/account EscrowAccount @relation\(fields: \[escrowAccountId\][^)]*onDelete:\s*Restrict/);
  });

  it(
    "FIXED: EscrowDeposit.account (-> EscrowAccount) is now RESTRICT, aligned with every other escrow table's convention",
    () => {
      // Re-checked against U2's current tip (bbb3abf2+) per the coordinator's
      // request: EscrowDeposit's schema doc comment now reads "Aligned with
      // U1 round-2 hardening (C3/H6): RESTRICT, not CASCADE" — the
      // inconsistency flagged in this suite's first pass has been fixed. All
      // 5 escrow tables (EscrowLedgerEntry, EscrowReservation,
      // EscrowReservationReleaseEvent, EscrowBrandDebt, EscrowDeposit) now
      // uniformly RESTRICT on their EscrowAccount relation.
      const depositModelStart = schema.indexOf("model EscrowDeposit");
      const nextModelStart = schema.indexOf("\nmodel ", depositModelStart + 1);
      const depositBlock = schema.slice(
        depositModelStart,
        nextModelStart === -1 ? undefined : nextModelStart,
      );
      expect(depositBlock).toMatch(
        /account EscrowAccount @relation\(fields: \[escrowAccountId\][^)]*onDelete:\s*Restrict/,
      );
      expect(depositBlock).not.toMatch(/onDelete:\s*Cascade/);
    },
  );
});
