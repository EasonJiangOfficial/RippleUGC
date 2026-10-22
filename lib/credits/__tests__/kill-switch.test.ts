/**
 * The Hyper Credit kill switch (lib/credits/kill-switch.ts).
 *
 * IT FAILS CLOSED — the OPPOSITE of lib/escrow/kill-switch.ts, which
 * deliberately fails OPEN so a transient Postgres blip cannot freeze all
 * creator payouts. The asymmetry is the point: a refused schedule is visible
 * and retryable, whereas work delivered without a debit is silent, unbilled and
 * unrecoverable. These tests pin the DIRECTION, so a future "consistency" edit
 * that copies escrow's fail-open default has to delete an explicit assertion.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// vi.mock is HOISTED above every top-level const, so the factory cannot close
// over a `const fp` — it would read it before initialization. Same fix as
// lib/escrow/__tests__/ledger.test.ts: a hoisted holder plus a Proxy that
// re-reads `holder.current` on EVERY property access, so the production
// module can capture `prisma` at import time while the fake is swapped in
// afterwards. The fake's methods close over their Maps and never use `this`,
// so calling them through the Proxy is safe.
const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { readCreditKillSwitch, creditSpendRefusal } from "@/lib/credits/kill-switch";
import { debitCredits } from "@/lib/credits/debit";
import { refundCredits } from "@/lib/credits/refund";
import { grantCycleCredits } from "@/lib/credits/cycle";

beforeEach(() => {
  fp.reset();
});

/**
 * A representative billable action for the switch tests. ⬅️ Was `POST` until
 * 2026-08-08; `POST` is no longer a CURRENT billable action (the API rail is not
 * credit-metered) so it no longer type-checks as a debit input. Nothing here
 * depends on WHICH action it is — only that the debit is real and funded.
 */
// EDIT since 2026-10-21: it is the only action a new debit may charge.
const POST = {
  action: "EDIT" as const,
  refType: "EDIT_REQUEST",
  refId: "g1",
};

describe("readCreditKillSwitch", () => {
  it("treats a MISSING row as disengaged, so a freshly-migrated database bills normally", async () => {
    const state = await readCreditKillSwitch();
    expect(state.engaged).toBe(false);
  });

  it("reads an engaged row with its reason", async () => {
    fp.setKillSwitch({ engaged: true, reason: "double-charge suspected" });
    const state = await readCreditKillSwitch();
    expect(state.engaged).toBe(true);
    expect(state.reason).toBe("double-charge suspected");
  });

  it("FAILS CLOSED when the read itself throws", async () => {
    fp.failNextKillSwitchRead(new Error("pool timeout"));
    const state = await readCreditKillSwitch();
    expect(state.engaged).toBe(true);
    expect(state.readFailed).toBe(true);
  });
});

describe("creditSpendRefusal", () => {
  it("does not refuse when the switch is absent", async () => {
    expect((await creditSpendRefusal()).refused).toBe(false);
  });

  it("refuses when engaged, and surfaces the operator's reason verbatim", async () => {
    fp.setKillSwitch({ engaged: true, reason: "ticket #42" });
    const r = await creditSpendRefusal();
    expect(r.refused).toBe(true);
    if (!r.refused) throw new Error("unreachable");
    expect(r.reason).toContain("ticket #42");
  });

  it("refuses when the switch cannot be READ (fail closed)", async () => {
    fp.failNextKillSwitchRead();
    const r = await creditSpendRefusal();
    expect(r.refused).toBe(true);
  });

  it("stops refusing once the switch is disengaged (no deploy needed, no sticky latch)", async () => {
    fp.setKillSwitch({ engaged: true });
    expect((await creditSpendRefusal()).refused).toBe(true);
    fp.setKillSwitch({ engaged: false });
    expect((await creditSpendRefusal()).refused).toBe(false);
  });
});

describe("the switch is actually WIRED into the debit path", () => {
  it("an engaged switch turns a fully-funded debit into a typed CREDITS_HALTED refusal that writes nothing", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 100 });
    fp.setKillSwitch({ engaged: true, reason: "incident" });

    const res = await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "halted" });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("CREDITS_HALTED");

    const acct = await fp.client.creditAccount.findUnique({ where: { userId: "u1" } });
    expect(acct!.balanceCredits.toNumber()).toBe(100);
    expect([...fp.ledgerEntries.values()].filter((e) => e.type === "DEBIT")).toHaveLength(0);
  });

  it("an UNREADABLE switch also blocks the debit (fail closed end-to-end)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 100 });
    fp.failNextKillSwitchRead();
    const res = await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "unreadable" });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.reason).toBe("CREDITS_HALTED");
  });

  it("an ALREADY-CHARGED debit still replays successfully while halted (the work is already paid for)", async () => {
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 100 });
    await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "k" });
    fp.setKillSwitch({ engaged: true });

    const replay = await debitCredits({ userId: "u1", plan: "PRO", ...POST, idempotencyKey: "k" });
    expect(replay.ok).toBe(true);
    if (!replay.ok) throw new Error("unreachable");
    if (!replay.metered) throw new Error("expected a metered result");
    expect(replay.duplicate).toBe(true);
  });
});

describe("the switch does NOT block paying the user back", () => {
  it("a REFUND still works while the switch is engaged", async () => {
    // Fail-closed means "do not let value OUT unbilled". Refunds move value
    // back TO the user, so blocking them would only punish the user for our
    // incident.
    await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    await debitCredits({
      userId: "u1",
      plan: "PRO",
      action: "EDIT",
      refType: "EDIT_JOB",
      refId: "j",
      idempotencyKey: "c",
    });
    fp.setKillSwitch({ engaged: true });

    const res = await refundCredits({
      userId: "u1",
      refType: "EDIT_JOB",
      refId: "j",
      idempotencyKey: "r",
    });
    expect(res.ok).toBe(true);
  });

  it("a GRANT still works while the switch is engaged", async () => {
    fp.setKillSwitch({ engaged: true });
    const res = await grantCycleCredits({ userId: "u1", plan: "PRO", cycleKey: "2026-07", credits: 10 });
    expect(res.grantedCredits).toBe(10);
  });
});
