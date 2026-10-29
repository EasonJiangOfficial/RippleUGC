/**
 * lib/editor/__tests__/withdrawal.test.ts
 *
 * THE WITHDRAWAL *ASK* — the whole lifecycle, and every refusal.
 *
 * Owner, 2026-08-09, verbatim: "dont make it automatically then just have it
 * send a notification to my email, have them input their paypal email though".
 * Earlier the same day: "minimum threshold is 10 credits" — 1 credit = $1.00 =
 * 100 cents (lib/credits/cash-value.ts), so the floor is 1000 cents.
 *
 * ⚠️ NO PROVIDER IS EVER CONTACTED IN THIS FILE, AND THERE IS NOTHING TO MOCK
 * AWAY: `lib/editor/withdrawal.ts` imports no payout rail. That is asserted
 * structurally in `./withdrawal-moves-no-money.test.ts`, which is the guard
 * that would go red if someone wired this lane into `sendEditorPayout`.
 *
 * The three properties that matter most, in order:
 *   1. the FLOOR is enforced and the refusal NAMES THE SHORTFALL;
 *   2. ONE OPEN REQUEST AT A TIME survives a concurrent double-click, because
 *      the DATABASE refuses the second insert — not because a handler checked;
 *   3. the same money can never be asked for twice: a committed amount is
 *      subtracted from the balance until (and unless) the request is cancelled.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  editorEarning: { aggregate: vi.fn() },
  editorWithdrawalRequest: {
    aggregate: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  editorPayoutAccount: { findUnique: vi.fn() },
  // The TAX GATE (owner 2026-08-09). `getEditorTaxFormStatus` and
  // `getFiledEditorTaxFormId` both read this table.
  editorTaxForm: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

/**
 * ⚠️ THE DISCORD GATE DEFAULTS TO OPEN, for the same reason the tax gate
 * defaults to satisfied: it is a NEW blocker (owner 2026-08-14) sitting in
 * front of every pre-existing assertion in this file, and defaulting it CLOSED
 * would silently convert all of them into tests of the blocked state. Its own
 * behaviour has its own describe block at the bottom.
 *
 * The MODULE is faked rather than the network underneath it, because
 * `lib/discord/payout-gate.ts` reaches Discord through `./membership` and this
 * suite must not make — or even be capable of making — a network call.
 */
const discordGate = vi.hoisted(() => ({
  current: {
    allowed: true,
    reason: "member" as string,
    message: "You're in the Ripple Discord, so withdrawals are open to you.",
    joinUrl: "https://discord.gg/KCC4QztBh",
    actionLabel: "Open Discord",
    userActionable: false,
  },
}));
vi.mock("@/lib/discord/payout-gate", () => ({
  assertEditorPayoutAllowed: vi.fn(async () => discordGate.current),
}));

/** Put the gate in a named state for one test. Reset in `beforeEach`. */
const DISCORD_MEMBER = {
  allowed: true,
  reason: "member",
  message: "You're in the Ripple Discord, so withdrawals are open to you.",
  joinUrl: "https://discord.gg/KCC4QztBh",
  actionLabel: "Open Discord",
  userActionable: false,
};
const DISCORD_NOT_A_MEMBER = {
  allowed: false,
  reason: "not_in_guild",
  message: "Join the Ripple Discord with the account you connected, then request your withdrawal. Your balance is safe and is waiting for you.",
  joinUrl: "https://discord.gg/KCC4QztBh",
  actionLabel: "Join the Discord",
  userActionable: true,
};
/**
 * ⛔ `not_configured` IS "WE COULD NOT CHECK" — CHANGED BY THE OWNER 2026-08-29.
 *
 * It used to mean "there is nothing to check on this deployment": the roadmap
 * skipped the Discord step and the money gate let everything through. That made
 * a MISCONFIGURATION silently waive the owner's payout rule ("only if theyre on
 * the discord they should be able to be paid out") for every editor — and it is
 * what production actually did, with placeholder env vars, until 2026-08-29.
 * Reading env vars cannot tell "there is no Discord" from "ours is misconfigured",
 * so this now refuses like any other unverifiable answer: DISCORD_UNVERIFIED,
 * never NO_DISCORD, and the step shows as pending on us rather than skipped.
 */
const DISCORD_NOT_CONFIGURED = {
  allowed: false,
  reason: "not_configured",
  message: "Withdrawals are temporarily unavailable: the Discord check isn't set up on our side yet. Nothing you did, and your balance is untouched — we're on it.",
  joinUrl: "https://discord.gg/KCC4QztBh",
  actionLabel: "Join the Discord",
  userActionable: false,
};
const DISCORD_NOT_LINKED = {
  allowed: false,
  reason: "not_linked",
  message: "Connect your Discord account before requesting a withdrawal. We pay editors who are in the Ripple Discord, and connecting takes a few seconds, and we only read your username.",
  joinUrl: "https://discord.gg/KCC4QztBh",
  actionLabel: "Connect Discord",
  userActionable: true,
};
/** The three INDETERMINATE answers: our bot, our rate limit, Discord's uptime. */
function discordUnverifiable(reason: "bot_misconfigured" | "rate_limited" | "unreachable") {
  return {
    allowed: false,
    reason,
    message:
      "We couldn't check your Discord membership because our own Discord bot is misconfigured. This is on us, not you. Your balance is untouched; try again once we've fixed it.",
    joinUrl: "https://discord.gg/KCC4QztBh",
    actionLabel: "Join the Discord",
    userActionable: false,
  };
}

import {
  EDITOR_WITHDRAWAL_MINIMUM_CENTS,
  EDITOR_WITHDRAWAL_COMMITTED_STATUSES,
  cancelEditorWithdrawalRequest,
  getEditorWithdrawalSummary,
  listEditorWithdrawalHistory,
  listEditorWithdrawalRequests,
  parseWithdrawalAmountCredits,
  requestEditorWithdrawal,
  settleEditorWithdrawalRequest,
} from "../withdrawal";
import { editorDiscordRequirement } from "../onboarding";
import {
  buildEditorOnboardingRoadmap,
  isEditorOnboardingComplete,
} from "../onboarding-roadmap-shared";

const DESTINATION = {
  paypalEmailEncrypted: "gcm:cipher",
  paypalEmailMasked: "ed****@example.com",
  version: 1,
};

/** A stored EditorPayoutAccount, as `getEditorPayoutAccountView` selects it. */
const ACCOUNT_VIEW_ROW = {
  paypalEmailMasked: "ed****@example.com",
  version: 1,
  updatedAt: new Date("2026-08-09T10:00:00Z"),
  // The ONE tax question, answered: an editor in the Philippines.
  usPerson: false,
};

/** A FILED W-8BEN, as `getEditorTaxFormStatus` selects it. */
const FILED_TAX_FORM = {
  id: "tf_1",
  formType: "W8BEN",
  status: "FILED",
  contentType: "application/pdf",
  sizeBytes: 51200,
  uploadedAt: new Date("2026-08-09T09:00:00Z"),
  supersededAt: null,
  createdAt: new Date("2026-08-09T08:00:00Z"),
};

function seed({
  recordedCents = 0,
  // ⚠️ SETTLED ONLY (owner 2026-08-28). `getEditorWithdrawalSummary` aggregates
  // `status: "SETTLED"` now — an open REQUESTED row no longer subtracts, so a
  // fixture that wants a smaller balance must say money actually LEFT.
  settledCents = 0,
  openRequest = null as null | Record<string, unknown>,
  hasDestination = true,
  // ⚠️ THE TAX GATE DEFAULTS TO SATISFIED. It is a NEW blocker (owner
  // 2026-08-09) sitting in front of every pre-existing assertion in this file;
  // defaulting it to "missing" would silently convert all of them into tests of
  // the blocked state. The gate has its own describe block below.
  usPerson = false as boolean | null,
  hasTaxForm = true,
  // ⚠️ HISTORY DEFAULTS TO EMPTY. `getEditorWithdrawalSummary` now reads it in
  // the same `Promise.all` as everything else above — an unmocked `findMany`
  // would return `undefined` from the bare `vi.fn()` and crash `.map()` in
  // EVERY test in this file, not just the ones about history. Its own describe
  // block below overrides this per test.
  history = [] as Record<string, unknown>[],
}) {
  db.editorEarning.aggregate.mockResolvedValue({
    _sum: { amountCents: recordedCents },
  });
  db.editorWithdrawalRequest.aggregate.mockResolvedValue({
    _sum: { amountCents: settledCents },
  });
  db.editorWithdrawalRequest.findFirst.mockResolvedValue(openRequest);
  db.editorWithdrawalRequest.findMany.mockResolvedValue(history);
  db.editorPayoutAccount.findUnique.mockImplementation(
    async ({ select }: { select: Record<string, boolean> }) => {
      if (!hasDestination) return null;
      // `getEditorPayoutAccountView` and `requestEditorWithdrawal` select
      // different shapes off the same row; serve whichever was asked for.
      return select.paypalEmailEncrypted
        ? DESTINATION
        : { ...ACCOUNT_VIEW_ROW, usPerson };
    },
  );
  db.editorTaxForm.findFirst.mockImplementation(async () =>
    hasTaxForm ? FILED_TAX_FORM : null,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  discordGate.current = { ...DISCORD_MEMBER };
  seed({});
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the derived balance", () => {
  it("is RECORDED earnings minus what has actually been PAID OUT", async () => {
    seed({ recordedCents: 3500, settledCents: 1050 });
    const summary = await getEditorWithdrawalSummary("ed_1");
    expect(summary.recordedCents).toBe(3500);
    expect(summary.committedCents).toBe(1050);
    expect(summary.availableCents).toBe(2450);
    expect(summary.availableCredits).toBe("24.50");
  });

  it("⛔ SUBTRACTS SETTLED ONLY — an open request does NOT reduce the balance", async () => {
    // Owner, 2026-08-28, verbatim: *"it shoudlnt reduce the blaance they have
    // until I have approved the payout on discord"*. Before this the aggregate
    // named BOTH statuses and an editor who asked for their whole balance
    // watched it read $0.00 while nobody had paid them anything.
    //
    // ⛔ WHAT KEEPS THIS SAFE is the partial unique index
    // `EditorWithdrawalRequest_one_open_per_editor_idx` — at most ONE open row
    // can exist, and `requestEditorWithdrawal` refuses ALREADY_OPEN before it
    // even parses an amount, so the ceiling is never read while a request is
    // open. See `withdrawal-schema-consistency.test.ts` for the DB proof.
    await getEditorWithdrawalSummary("ed_1");
    expect(db.editorWithdrawalRequest.aggregate).toHaveBeenCalledWith({
      where: { editorUserId: "ed_1", status: "SETTLED" },
      _sum: { amountCents: true },
    });
  });

  it("a SETTLED request stays subtracted FOREVER — that money left", async () => {
    // The half of the old rule that must NEVER be relaxed: if a settled amount
    // were released the editor could ask again for money already PayPal'd.
    seed({ recordedCents: 4000, settledCents: 4000 });
    const summary = await getEditorWithdrawalSummary("ed_1");
    expect(summary.availableCents).toBe(0);
    expect(summary.settledCents).toBe(4000);
    expect(summary.canRequest).toBe(false);
  });

  it("an OPEN request leaves the balance whole and is reported as `pendingCents`", async () => {
    seed({
      recordedCents: 4000,
      settledCents: 0,
      openRequest: {
        id: "wr_1",
        editorUserId: "ed_1",
        amountCents: 4000,
        status: "REQUESTED",
        paypalEmailMasked: "ed****@example.com",
        requestedAt: new Date("2026-08-28T10:00:00Z"),
        settledAt: null,
        cancelledAt: null,
        cancelReason: null,
      },
    });
    const summary = await getEditorWithdrawalSummary("ed_1");
    // The whole balance was asked for, and it is ALL still theirs.
    expect(summary.availableCents).toBe(4000);
    expect(summary.availableCredits).toBe("40.00");
    expect(summary.pendingCents).toBe(4000);
    expect(summary.settledCents).toBe(0);
    // …but they cannot ask again. That is what stops the double-spend.
    expect(summary.canRequest).toBe(false);
  });

  it("EXCLUDES a cancelled request — cancelling releases the money", async () => {
    await getEditorWithdrawalSummary("ed_1");
    const where = db.editorWithdrawalRequest.aggregate.mock.calls[0][0].where;
    // Non-vacuity: the filter must actually exist and name a real status.
    expect(where.status).toBe("SETTLED");
    expect(where.status).not.toBe("CANCELLED");
    // The admin payout rail still reads the WIDER pair — it may not send cash
    // on an earning an open request is already asking for.
    expect([...EDITOR_WITHDRAWAL_COMMITTED_STATUSES]).toEqual([
      "REQUESTED",
      "SETTLED",
    ]);
  });

  it("only counts RECORDED earnings — a PAID or FAILED row is not withdrawable", async () => {
    await getEditorWithdrawalSummary("ed_1");
    expect(db.editorEarning.aggregate).toHaveBeenCalledWith({
      where: { editorUserId: "ed_1", status: "RECORDED" },
      _sum: { amountCents: true },
    });
  });

  it("is scoped to the editor's OWN rows and nobody else's", async () => {
    await getEditorWithdrawalSummary("ed_1");
    expect(db.editorEarning.aggregate.mock.calls[0][0].where.editorUserId).toBe("ed_1");
    expect(
      db.editorWithdrawalRequest.aggregate.mock.calls[0][0].where.editorUserId,
    ).toBe("ed_1");
    expect(
      db.editorWithdrawalRequest.findFirst.mock.calls[0][0].where.editorUserId,
    ).toBe("ed_1");
  });

  it("FLOORS at zero rather than reporting a negative balance", async () => {
    // Reachable when an earning leaves the RECORDED pool underneath a SETTLED
    // request (the separate, flag-gated admin payout path). A negative number
    // must read as "nothing available", never as a credit.
    seed({ recordedCents: 350, settledCents: 1050 });
    const summary = await getEditorWithdrawalSummary("ed_1");
    expect(summary.availableCents).toBe(0);
    expect(summary.canRequest).toBe(false);
  });

  it("never selects the ciphertext into the summary", async () => {
    seed({ recordedCents: 5000 });
    const summary = await getEditorWithdrawalSummary("ed_1");
    expect(JSON.stringify(summary)).not.toContain("gcm:cipher");
    expect(summary.paypalEmailMasked).toBe("ed****@example.com");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("THE OWNER'S FLOOR — 10 credits", () => {
  it("is 1000 cents, derived from 10 credits and not hard-coded", () => {
    expect(EDITOR_WITHDRAWAL_MINIMUM_CENTS).toBe(1000);
  });

  it("refuses below the floor and NAMES THE SHORTFALL in both units", async () => {
    // Three delivered edits at 350 cents = 1050. Two is 700 — 300 short.
    seed({ recordedCents: 700 });
    const result = await requestEditorWithdrawal("ed_1");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("BELOW_MINIMUM");
    // The NUMBER is the whole content of the message — "below the minimum"
    // makes the editor go and work out how much more they need.
    expect(result.error).toContain("3.00");
    expect(result.error).toContain("7.00");
    expect(result.error).toContain("10.00");
    expect(result.summary.shortfallCents).toBe(300);

    // ⛔ AND NOTHING WAS WRITTEN.
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("accepts EXACTLY the floor — 1000 cents is not 'below'", async () => {
    seed({ recordedCents: 1000 });
    db.editorWithdrawalRequest.create.mockResolvedValue({
      id: "wr_1",
      amountCents: 1000,
      status: "REQUESTED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-09T12:00:00Z"),
      settledAt: null,
      cancelledAt: null,
    });
    const result = await requestEditorWithdrawal("ed_1");
    expect(result.ok).toBe(true);
  });

  it("accepts three delivered edits (1050 cents) — the real first payout", async () => {
    seed({ recordedCents: 1050 });
    db.editorWithdrawalRequest.create.mockResolvedValue({
      id: "wr_1",
      amountCents: 1050,
      status: "REQUESTED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-09T12:00:00Z"),
      settledAt: null,
      cancelledAt: null,
    });
    const result = await requestEditorWithdrawal("ed_1");
    if (!result.ok) throw new Error("unreachable");
    expect(result.request.amountCents).toBe(1050);
    expect(result.request.amountCredits).toBe("10.50");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("a destination is required before anything can be asked for", () => {
  it("refuses with NO_DESTINATION when no PayPal email is on file", async () => {
    seed({ recordedCents: 5000, hasDestination: false });
    const result = await requestEditorWithdrawal("ed_1");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_DESTINATION");
    expect(result.error).toMatch(/payout email/i);
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("refuses if the destination disappears between the check and the write", async () => {
    // The summary said "configured", then the row was deleted. Refuse cleanly
    // rather than inserting a request with no address (the CHECK would reject
    // it anyway, but a constraint error is a worse message).
    seed({ recordedCents: 5000 });
    db.editorPayoutAccount.findUnique.mockImplementation(
      async ({ select }: { select: Record<string, boolean> }) =>
        select.paypalEmailEncrypted ? null : ACCOUNT_VIEW_ROW,
    );
    const result = await requestEditorWithdrawal("ed_1");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_DESTINATION");
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("ONE OPEN REQUEST AT A TIME", () => {
  it("refuses a second ask while one is open, and says how much is waiting", async () => {
    seed({
      recordedCents: 5000,
      settledCents: 0,
      openRequest: {
        id: "wr_open",
        amountCents: 1050,
        status: "REQUESTED",
        paypalEmailMasked: "ed****@example.com",
        requestedAt: new Date("2026-08-09T10:00:00Z"),
        settledAt: null,
        cancelledAt: null,
      },
    });
    const result = await requestEditorWithdrawal("ed_1");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("ALREADY_OPEN");
    expect(result.error).toContain("10.50");
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("⚠️ THE DOUBLE-CLICK: two concurrent asks produce EXACTLY ONE request", async () => {
    // ═══ THE FAILURE THIS PREVENTS ═══════════════════════════════════════
    // Both calls read "no open request" (they interleave BEFORE either
    // insert), so the handler-level pre-check passes for both. Only the
    // PARTIAL UNIQUE INDEX
    // (`EditorWithdrawalRequest_one_open_per_editor_idx` — editorUserId WHERE
    // status='REQUESTED') stops the second insert. Without it the OWNER IS
    // EMAILED TWICE FOR THE SAME MONEY and pays it twice BY HAND — a double
    // payment with no reconciler and no provider idempotency key watching,
    // because the duplicate has moved out of the code and into a person.
    seed({ recordedCents: 1050 });

    let inserted = 0;
    db.editorWithdrawalRequest.create.mockImplementation(async () => {
      inserted += 1;
      if (inserted > 1) {
        // What Postgres actually raises on the partial unique index.
        throw Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
        });
      }
      return {
        id: "wr_1",
        amountCents: 1050,
        status: "REQUESTED",
        paypalEmailMasked: "ed****@example.com",
        requestedAt: new Date("2026-08-09T12:00:00Z"),
        settledAt: null,
        cancelledAt: null,
      };
    });

    const [a, b] = await Promise.all([
      requestEditorWithdrawal("ed_1"),
      requestEditorWithdrawal("ed_1"),
    ]);

    // ⚠️ NON-VACUITY FIRST. Both calls must have REACHED the insert — if the
    // pre-check had rejected one of them this test would "pass" while proving
    // nothing about the index, which is the only thing that actually holds
    // under real concurrency.
    expect(db.editorWithdrawalRequest.create).toHaveBeenCalledTimes(2);

    const results = [a, b];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const loser = results.find((r) => !r.ok);
    expect(loser).toBeDefined();
    if (loser && !loser.ok) expect(loser.refusal).toBe("ALREADY_OPEN");
  });

  it("the loser of the race does NOT get a notification ciphertext", async () => {
    // The route only notifies the owner on `ok: true`, so the losing caller
    // carries nothing that could produce a second email.
    seed({ recordedCents: 1050 });
    db.editorWithdrawalRequest.create.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    const result = await requestEditorWithdrawal("ed_1");
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("gcm:cipher");
  });

  it("rethrows a NON-unique database error rather than reporting ALREADY_OPEN", async () => {
    // Swallowing a connection failure as "you already have a request" would
    // tell an editor a comforting lie about a row that does not exist.
    seed({ recordedCents: 1050 });
    db.editorWithdrawalRequest.create.mockRejectedValue(new Error("connection lost"));
    await expect(requestEditorWithdrawal("ed_1")).rejects.toThrow("connection lost");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("what the created request records", () => {
  beforeEach(() => {
    seed({ recordedCents: 1400 });
    db.editorWithdrawalRequest.create.mockResolvedValue({
      id: "wr_1",
      amountCents: 1400,
      status: "REQUESTED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-09T12:00:00Z"),
      settledAt: null,
      cancelledAt: null,
    });
  });

  it("SNAPSHOTS the destination, so a later edit cannot rewrite history", async () => {
    await requestEditorWithdrawal("ed_1");
    const data = db.editorWithdrawalRequest.create.mock.calls[0][0].data;
    expect(data.paypalEmailEncrypted).toBe("gcm:cipher");
    expect(data.paypalEmailMasked).toBe("ed****@example.com");
    expect(data.destinationVersion).toBe(1);
  });

  it("commits the WHOLE available balance when no amount is given", async () => {
    // ⚠️ THIS USED TO SAY "the amount is never a client input". Since
    // 2026-08-14 it can be (owner: *"also allow them to choose the amount"*),
    // so what survives is the DEFAULT: omit it and you get everything, which
    // is what every caller written before the input still does.
    await requestEditorWithdrawal("ed_1");
    expect(db.editorWithdrawalRequest.create.mock.calls[0][0].data.amountCents).toBe(
      1400,
    );
  });

  it("opens as REQUESTED, with no settled/cancelled timestamps", async () => {
    await requestEditorWithdrawal("ed_1");
    expect(db.editorWithdrawalRequest.create.mock.calls[0][0].data.status).toBe(
      "REQUESTED",
    );
  });

  it("hands the ciphertext to the CALLER for the owner email, not to a browser", async () => {
    const result = await requestEditorWithdrawal("ed_1");
    if (!result.ok) throw new Error("unreachable");
    // It is on the result (the route passes it to the notifier)…
    expect(result.ownerNotificationCiphertext).toBe("gcm:cipher");
    // …and NOT on the `request` view the route actually serialises.
    expect(JSON.stringify(result.request)).not.toContain("gcm:cipher");
    expect(result.request.paypalEmailMasked).toBe("ed****@example.com");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the admin transitions", () => {
  const SETTLED_ROW = {
    id: "wr_1",
    amountCents: 1050,
    status: "SETTLED",
    paypalEmailMasked: "ed****@example.com",
    requestedAt: new Date("2026-08-09T12:00:00Z"),
    settledAt: new Date("2026-08-10T09:00:00Z"),
    cancelledAt: null,
  };

  /**
   * Put a REAL open row in front of `assertResolvable`. Every pre-existing test
   * in this block leaves `findFirst` at the `seed({})` default of `null`, which
   * short-circuits the new gates and leaves them testing exactly what they
   * always tested — the CAS.
   */
  function seedOpenRequest({
    amountCents,
    recordedCents,
    settledCents = 0,
    editorUserId = "ed_1",
  }: {
    amountCents: number;
    recordedCents: number;
    settledCents?: number;
    editorUserId?: string;
  }) {
    db.editorWithdrawalRequest.findFirst.mockResolvedValue({
      editorUserId,
      amountCents,
    });
    db.editorEarning.aggregate.mockResolvedValue({
      _sum: { amountCents: recordedCents },
    });
    db.editorWithdrawalRequest.aggregate.mockResolvedValue({
      _sum: { amountCents: settledCents },
    });
  }

  it("SETTLE is a CAS on REQUESTED — two admins produce ONE settlement", async () => {
    db.editorWithdrawalRequest.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    db.editorWithdrawalRequest.findUnique.mockResolvedValue(SETTLED_ROW);

    const first = await settleEditorWithdrawalRequest("wr_1", "admin_1", "PP-123");
    const second = await settleEditorWithdrawalRequest("wr_1", "admin_2", "PP-456");

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.refusal).toBe("NOT_OPEN");

    expect(db.editorWithdrawalRequest.updateMany.mock.calls[0][0].where).toEqual({
      id: "wr_1",
      status: "REQUESTED",
    });
  });

  it("records WHO settled it and their free-text note", async () => {
    db.editorWithdrawalRequest.updateMany.mockResolvedValue({ count: 1 });
    db.editorWithdrawalRequest.findUnique.mockResolvedValue(SETTLED_ROW);
    await settleEditorWithdrawalRequest("wr_1", "admin_1", "  PayPal 8XY  ");
    const data = db.editorWithdrawalRequest.updateMany.mock.calls[0][0].data;
    expect(data.settledByUserId).toBe("admin_1");
    expect(data.settlementNote).toBe("PayPal 8XY");
    expect(data.status).toBe("SETTLED");
  });

  it("⛔ SETTLE NEVER *WRITES* AN EditorEarning ROW", async () => {
    // `EditorEarning.status = 'PAID'` means a PROVIDER accepted a send and the
    // row carries its reference (`EditorEarning_paid_requires_provenance`, plus
    // a UNIQUE payoutProviderId). One hand-made PayPal reference cannot legally
    // stamp the N earnings a withdrawal covers, so this lane does not try —
    // what stops the money being asked for twice is the SETTLED request
    // staying subtracted from the derived balance.
    //
    // ⚠️ REWRITTEN 2026-08-28, DELIBERATELY. This used to also assert
    // `editorEarning.aggregate` was never CALLED, which is a read, not a write —
    // and that assertion encoded the very bug the settle-time ceiling fixes:
    // settle MUST re-derive the balance (RECORDED earnings minus SETTLED
    // requests) before telling the owner he paid, or an editor can forfeit the
    // accruals behind an open request and still be paid for them. The property
    // `payout-write-ownership.test.ts` actually reserves is the WRITE, so that
    // is what this asserts, and it stays exactly as strict.
    seedOpenRequest({ amountCents: 1050, recordedCents: 1050 });
    db.editorWithdrawalRequest.updateMany.mockResolvedValue({ count: 1 });
    db.editorWithdrawalRequest.findUnique.mockResolvedValue(SETTLED_ROW);
    await settleEditorWithdrawalRequest("wr_1", "admin_1", null);
    expect(db.editorEarning).not.toHaveProperty("updateMany");
    expect(db.editorEarning).not.toHaveProperty("update");
    expect(db.editorEarning).not.toHaveProperty("create");
    expect(db.editorEarning).not.toHaveProperty("delete");
    // The READ is required and is the whole point of the settle-time ceiling.
    expect(db.editorEarning.aggregate).toHaveBeenCalledWith({
      where: { editorUserId: "ed_1", status: "RECORDED" },
      _sum: { amountCents: true },
    });
  });

  it("CANCEL releases the commitment", async () => {
    db.editorWithdrawalRequest.updateMany.mockResolvedValue({ count: 1 });
    db.editorWithdrawalRequest.findUnique.mockResolvedValue({
      ...SETTLED_ROW,
      status: "CANCELLED",
      settledAt: null,
      cancelledAt: new Date("2026-08-10T09:00:00Z"),
    });
    const result = await cancelEditorWithdrawalRequest("wr_1", "admin_1", "editor asked");
    expect(result.ok).toBe(true);
    const data = db.editorWithdrawalRequest.updateMany.mock.calls[0][0].data;
    expect(data.status).toBe("CANCELLED");
    expect(data.cancelReason).toBe("editor asked");
    // A CANCELLED row is not in the committed set, so the amount stops being
    // subtracted and the money becomes withdrawable again.
    expect([...EDITOR_WITHDRAWAL_COMMITTED_STATUSES]).not.toContain("CANCELLED");
  });

  it("distinguishes NOT_FOUND from ALREADY-terminal", async () => {
    db.editorWithdrawalRequest.updateMany.mockResolvedValue({ count: 0 });
    db.editorWithdrawalRequest.findUnique.mockResolvedValueOnce(null);
    const missing = await settleEditorWithdrawalRequest("nope", "admin_1", null);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.refusal).toBe("NOT_FOUND");

    db.editorWithdrawalRequest.findUnique.mockResolvedValueOnce(SETTLED_ROW);
    const terminal = await settleEditorWithdrawalRequest("wr_1", "admin_1", null);
    expect(terminal.ok).toBe(false);
    if (!terminal.ok) expect(terminal.refusal).toBe("NOT_OPEN");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛔ THE SETTLE-TIME CEILING — the money bug this file exists to stop coming
 * back.
 *
 * Earnings are minted when an editor CLAIMS a job and FORFEITED when they
 * RELEASE it (owner 2026-08-15, `forfeitEditorEarningInTx`). The ceiling was
 * checked only when the request was CREATED, so the whole exploit was
 * editor-triggerable in minutes and needed no admin mistake at all:
 *
 *   claim 4 jobs → $14 accrues → request $14 (create-time ceiling PASSES) →
 *   release all 4 → accruals FORFEITED → balance $0 → owner runs `/paid` or
 *   clicks "I paid this" → $14 leaves a human's PayPal for zero delivered edits.
 */
describe("⛔ THE BALANCE CAN FALL BETWEEN THE ASK AND THE SETTLE", () => {
  const SETTLED_ROW = {
    id: "wr_1",
    amountCents: 1400,
    status: "SETTLED",
    paypalEmailMasked: "ed****@example.com",
    requestedAt: new Date("2026-08-09T12:00:00Z"),
    settledAt: new Date("2026-08-10T09:00:00Z"),
    cancelledAt: null,
  };

  /** claim → request → release → settle. The reproduction, end to end. */
  function seedForfeitedAfterRequest() {
    // The open request still asks for the $14 that accrued at CLAIM…
    db.editorWithdrawalRequest.findFirst.mockResolvedValue({
      editorUserId: "ed_1",
      amountCents: 1400,
    });
    // …but every accrual behind it was FORFEITED when the editor released the
    // jobs, so NOTHING is RECORDED any more.
    db.editorEarning.aggregate.mockResolvedValue({ _sum: { amountCents: 0 } });
    db.editorWithdrawalRequest.aggregate.mockResolvedValue({
      _sum: { amountCents: 0 },
    });
    db.editorWithdrawalRequest.updateMany.mockResolvedValue({ count: 1 });
    db.editorWithdrawalRequest.findUnique.mockResolvedValue(SETTLED_ROW);
  }

  it("REFUSES the settle, and WRITES NOTHING, when the accruals were forfeited", async () => {
    seedForfeitedAfterRequest();

    const result = await settleEditorWithdrawalRequest("wr_1", "admin_1", "PP-1");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.refusal).toBe("BALANCE_FELL");
    // ⛔ THE PART THAT IS THE MONEY: no status flip happened.
    expect(db.editorWithdrawalRequest.updateMany).not.toHaveBeenCalled();
  });

  it("tells the owner the balance FELL, by how much, and NOT to send it", async () => {
    // A refusal that only says "failed" is how this gets worked around by hand:
    // the owner opens PayPal anyway. The sentence has to carry the numbers.
    seedForfeitedAfterRequest();
    const result = await settleEditorWithdrawalRequest("wr_1", "admin_1", null);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("DO NOT send the money");
    expect(result.error).toContain("14.00"); // what they asked for
    expect(result.error).toContain("0.00"); // what is actually left
    expect(result.error).toContain("RELEASE"); // why it moved
  });

  it("STILL SETTLES when the balance genuinely covers the request", async () => {
    db.editorWithdrawalRequest.findFirst.mockResolvedValue({
      editorUserId: "ed_1",
      amountCents: 1400,
    });
    // $20 recorded, $6 already paid out forever → $14 available, exactly enough.
    db.editorEarning.aggregate.mockResolvedValue({ _sum: { amountCents: 2000 } });
    db.editorWithdrawalRequest.aggregate.mockResolvedValue({
      _sum: { amountCents: 600 },
    });
    db.editorWithdrawalRequest.updateMany.mockResolvedValue({ count: 1 });
    db.editorWithdrawalRequest.findUnique.mockResolvedValue(SETTLED_ROW);

    const result = await settleEditorWithdrawalRequest("wr_1", "admin_1", "PP-9");
    expect(result.ok).toBe(true);
    expect(db.editorWithdrawalRequest.updateMany).toHaveBeenCalledTimes(1);
  });

  it("⛔ A SETTLED REQUEST KEEPS SUBTRACTING FOREVER — it is not released by time", async () => {
    // The whole reason SETTLED is terminal: it is money that LEFT. Here the
    // editor earned $20 and $20 has already been settled, so a second $14 ask
    // has nothing behind it.
    db.editorWithdrawalRequest.findFirst.mockResolvedValue({
      editorUserId: "ed_1",
      amountCents: 1400,
    });
    db.editorEarning.aggregate.mockResolvedValue({ _sum: { amountCents: 2000 } });
    db.editorWithdrawalRequest.aggregate.mockResolvedValue({
      _sum: { amountCents: 2000 },
    });
    db.editorWithdrawalRequest.updateMany.mockResolvedValue({ count: 1 });
    db.editorWithdrawalRequest.findUnique.mockResolvedValue(SETTLED_ROW);

    const result = await settleEditorWithdrawalRequest("wr_1", "admin_1", null);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.refusal).toBe("BALANCE_FELL");
    expect(db.editorWithdrawalRequest.updateMany).not.toHaveBeenCalled();
    // And the ceiling it consulted is the SETTLED sum — the same aggregate the
    // editor's own summary uses. One derivation, not two.
    expect(db.editorWithdrawalRequest.aggregate).toHaveBeenCalledWith({
      where: { editorUserId: "ed_1", status: "SETTLED" },
      _sum: { amountCents: true },
    });
  });

  it("⛔ SETTLE → CANCEL CANNOT RESTORE MONEY THAT WAS ALREADY SENT", async () => {
    // The double-pay direction: send the cash, then release the amount back into
    // the balance so it can be asked for again. The CAS on `status: REQUESTED`
    // is what stops it — a SETTLED row matches zero rows on the way back.
    db.editorWithdrawalRequest.findFirst
      // settle: the row is open
      .mockResolvedValueOnce({ editorUserId: "ed_1", amountCents: 1400 })
      // cancel, afterwards: nothing is open any more
      .mockResolvedValueOnce(null);
    db.editorEarning.aggregate.mockResolvedValue({ _sum: { amountCents: 2000 } });
    db.editorWithdrawalRequest.aggregate.mockResolvedValue({
      _sum: { amountCents: 0 },
    });
    db.editorWithdrawalRequest.updateMany
      .mockResolvedValueOnce({ count: 1 }) // the settle wins
      .mockResolvedValueOnce({ count: 0 }); // the cancel matches nothing
    db.editorWithdrawalRequest.findUnique.mockResolvedValue(SETTLED_ROW);

    const settled = await settleEditorWithdrawalRequest("wr_1", "admin_1", "PP-1");
    const released = await cancelEditorWithdrawalRequest("wr_1", "admin_2", "oops");

    expect(settled.ok).toBe(true);
    expect(released.ok).toBe(false);
    if (!released.ok) expect(released.refusal).toBe("NOT_OPEN");
    expect(db.editorWithdrawalRequest.updateMany.mock.calls[1][0].where).toEqual({
      id: "wr_1",
      status: "REQUESTED",
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * FOUR EYES, ON BOTH DOORS. `/paid` has refused a self-settle since 2026-08-14
 * (check 4 in lib/discord/commands/paid.ts) and the admin panel never did — the
 * control existed on ONE surface. It now lives in the shared function, so both
 * doors have it and a third door could not be opened without it.
 */
describe("⛔ AN ADMIN CANNOT DECIDE THEIR OWN WITHDRAWAL", () => {
  beforeEach(() => {
    db.editorWithdrawalRequest.findFirst.mockResolvedValue({
      editorUserId: "admin_who_edits",
      amountCents: 1400,
    });
    db.editorEarning.aggregate.mockResolvedValue({ _sum: { amountCents: 9999 } });
    db.editorWithdrawalRequest.aggregate.mockResolvedValue({
      _sum: { amountCents: 0 },
    });
    db.editorWithdrawalRequest.updateMany.mockResolvedValue({ count: 1 });
  });

  it("refuses SETTLE when the acting admin IS the editor — plenty of balance or not", async () => {
    const result = await settleEditorWithdrawalRequest(
      "wr_1",
      "admin_who_edits",
      "PP-1",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.refusal).toBe("SELF_DECISION");
    expect(db.editorWithdrawalRequest.updateMany).not.toHaveBeenCalled();
  });

  it("refuses CANCEL too — releasing your own money back is the double-pay direction", async () => {
    const result = await cancelEditorWithdrawalRequest(
      "wr_1",
      "admin_who_edits",
      "changed my mind",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.refusal).toBe("SELF_DECISION");
    expect(db.editorWithdrawalRequest.updateMany).not.toHaveBeenCalled();
  });

  it("lets a DIFFERENT admin settle it", async () => {
    db.editorWithdrawalRequest.findUnique.mockResolvedValue({
      id: "wr_1",
      amountCents: 1400,
      status: "SETTLED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-09T12:00:00Z"),
      settledAt: new Date("2026-08-10T09:00:00Z"),
      cancelledAt: null,
    });
    const result = await settleEditorWithdrawalRequest("wr_1", "someone_else", null);
    expect(result.ok).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the admin queue read", () => {
  it("puts OPEN requests first (oldest first), then resolved ones", async () => {
    // Sorting by the status STRING would order CANCELLED, REQUESTED, SETTLED
    // alphabetically and bury the only rows that need action.
    db.editorWithdrawalRequest.findMany
      .mockResolvedValueOnce([
        {
          id: "open_1",
          editorUserId: "ed_1",
          amountCents: 1050,
          status: "REQUESTED",
          paypalEmailMasked: "ed****@example.com",
          requestedAt: new Date("2026-08-01T00:00:00Z"),
          settledAt: null,
          cancelledAt: null,
          editor: { name: "Ed", email: "ed@example.com" },
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "settled_1",
          editorUserId: "ed_2",
          amountCents: 2000,
          status: "SETTLED",
          paypalEmailMasked: "zz****@example.com",
          requestedAt: new Date("2026-08-05T00:00:00Z"),
          settledAt: new Date("2026-08-06T00:00:00Z"),
          cancelledAt: null,
          editor: { name: null, email: "zz@example.com" },
        },
      ]);

    const rows = await listEditorWithdrawalRequests();
    expect(rows.map((r) => r.id)).toEqual(["open_1", "settled_1"]);
    expect(rows[0].amountCredits).toBe("10.50");
    // MASKED ONLY — the admin table never carries a real address.
    expect(JSON.stringify(rows)).not.toContain("gcm:cipher");
    expect(
      db.editorWithdrawalRequest.findMany.mock.calls[0][0].select,
    ).not.toHaveProperty("paypalEmailEncrypted");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE EDITOR'S OWN HISTORY — every request they have raised, not just the
 * open one. Two properties matter: it is SCOPED to the acting editor (never
 * `listEditorWithdrawalRequests`, the admin-wide read above), and a CANCELLED
 * row carries its `cancelReason`.
 */
describe("an editor's own withdrawal history", () => {
  const HISTORY_ROWS = [
    {
      id: "wr_3",
      editorUserId: "ed_1",
      amountCents: 500,
      status: "REQUESTED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-12T00:00:00Z"),
      settledAt: null,
      cancelledAt: null,
      cancelReason: null,
    },
    {
      id: "wr_2",
      editorUserId: "ed_1",
      amountCents: 1500,
      status: "SETTLED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-05T00:00:00Z"),
      settledAt: new Date("2026-08-06T00:00:00Z"),
      cancelledAt: null,
      cancelReason: null,
    },
    {
      id: "wr_1",
      editorUserId: "ed_1",
      amountCents: 1000,
      status: "CANCELLED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-01T00:00:00Z"),
      settledAt: null,
      cancelledAt: new Date("2026-08-02T00:00:00Z"),
      cancelReason: "editor changed their mind",
    },
  ];

  it("scopes the query to the acting editor — no other editor's rows can appear", async () => {
    db.editorWithdrawalRequest.findMany.mockResolvedValue(HISTORY_ROWS);
    await listEditorWithdrawalHistory("ed_1");
    expect(db.editorWithdrawalRequest.findMany.mock.calls[0][0].where).toEqual({
      editorUserId: "ed_1",
    });
  });

  it("returns EVERY status, and a CANCELLED row carries its cancelReason", async () => {
    db.editorWithdrawalRequest.findMany.mockResolvedValue(HISTORY_ROWS);
    const rows = await listEditorWithdrawalHistory("ed_1");
    expect(rows.map((r) => r.status)).toEqual(["REQUESTED", "SETTLED", "CANCELLED"]);
    const cancelled = rows.find((r) => r.status === "CANCELLED");
    expect(cancelled?.cancelReason).toBe("editor changed their mind");
    // A non-cancelled row never carries one.
    expect(rows.find((r) => r.status === "REQUESTED")?.cancelReason).toBeNull();
  });

  it("is included in getEditorWithdrawalSummary as `history`", async () => {
    seed({ recordedCents: 5000, history: HISTORY_ROWS });
    const summary = await getEditorWithdrawalSummary("ed_1");
    expect(summary.history).toHaveLength(3);
    expect(summary.history.map((r) => r.id)).toEqual(["wr_3", "wr_2", "wr_1"]);
  });

  it("never selects the ciphertext into a history row", async () => {
    db.editorWithdrawalRequest.findMany.mockResolvedValue(HISTORY_ROWS);
    const rows = await listEditorWithdrawalHistory("ed_1");
    expect(JSON.stringify(rows)).not.toContain("gcm:cipher");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛔ THE TAX CERTIFICATE GATE — owner, 2026-08-09: *"can I just send them a
 * form through ripple and they have to fill it out and reupload it into ripple
 * and we're good"*.
 *
 * A W-8BEN documents that a payment was correctly treated AT THE TIME IT WAS
 * MADE. Collected after the fact it documents nothing about the payments that
 * already happened — so the refusal has to sit on the REQUEST, in the same
 * shape as the owner's 10-credit floor, and not in a banner.
 */
describe("a signed tax form is required before anything can be asked for", () => {
  it("refuses when the US-person question has never been answered", async () => {
    seed({ recordedCents: 5000, usPerson: null, hasTaxForm: false });
    const result = await requestEditorWithdrawal("ed_1");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_TAX_FORM");
    // ⚠️ The message must name the QUESTION, not a form they have not been
    // told about — "tax form missing" to someone who was never asked anything
    // reads as a bug.
    expect(result.error).toMatch(/US person/i);
    expect(result.error).toMatch(/BEFORE you are paid/i);
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("refuses when the question is answered but no form came back, and NAMES the form", async () => {
    seed({ recordedCents: 5000, usPerson: false, hasTaxForm: false });
    const result = await requestEditorWithdrawal("ed_1");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_TAX_FORM");
    // "A tax form is required" makes a Filipino editor go and work out WHICH
    // of the IRS's forms a foreign contractor files.
    expect(result.error).toContain("W-8BEN");
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("names the W-9 instead for an editor who says they ARE a US person", async () => {
    seed({ recordedCents: 5000, usPerson: true, hasTaxForm: false });
    const result = await requestEditorWithdrawal("ed_1");
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain("W-9");
    expect(result.error).not.toContain("W-8BEN");
  });

  it("blocks BEFORE the money checks — the form is asked for on the first look", async () => {
    // An editor with 70 cents and no form should be told about the FORM, not
    // sent away to earn more and then told about the form.
    seed({ recordedCents: 70, usPerson: null, hasTaxForm: false });
    const result = await requestEditorWithdrawal("ed_1");
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_TAX_FORM");
  });

  it("still refuses NO_DESTINATION first — there is nothing to gate a payment to", async () => {
    seed({ recordedCents: 5000, hasDestination: false, hasTaxForm: false });
    const result = await requestEditorWithdrawal("ed_1");
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_DESTINATION");
  });

  it("`canRequest` is FALSE without a form — the button must not enable and then refuse", async () => {
    seed({ recordedCents: 5000, hasTaxForm: false });
    const summary = await getEditorWithdrawalSummary("ed_1");
    expect(summary.hasTaxForm).toBe(false);
    expect(summary.canRequest).toBe(false);
    // …and TRUE once it is on file, so the assertion is not vacuous.
    seed({ recordedCents: 5000, hasTaxForm: true });
    expect((await getEditorWithdrawalSummary("ed_1")).canRequest).toBe(true);
  });

  it("the summary carries PRESENCE ONLY — no key, no path, no document", async () => {
    seed({ recordedCents: 5000 });
    const summary = await getEditorWithdrawalSummary("ed_1");
    expect(summary.hasTaxForm).toBe(true);
    expect(summary.taxFormLabel).toBe("W-8BEN");
    expect(summary.usPerson).toBe(false);
    const raw = JSON.stringify(summary);
    expect(raw).not.toContain("editor-tax-forms");
    expect(raw).not.toContain("formStoragePath");
    expect(Object.keys(summary)).not.toContain("taxFormId");
  });

  it("SNAPSHOTS the certificate id onto the request", async () => {
    // ⚠️ THE AUDIT PROPERTY. Years later, "which W-8BEN was on file when this
    // was paid?" has exactly one answer, and re-uploading a form (which
    // SUPERSEDES rather than replaces) cannot rewrite it.
    seed({ recordedCents: 1400 });
    db.editorWithdrawalRequest.create.mockResolvedValue({
      id: "wr_1",
      amountCents: 1400,
      status: "REQUESTED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-09T12:00:00Z"),
      settledAt: null,
      cancelledAt: null,
    });
    await requestEditorWithdrawal("ed_1");
    expect(
      db.editorWithdrawalRequest.create.mock.calls[0][0].data.taxFormId,
    ).toBe("tf_1");
  });

  it("refuses if the form is superseded between the summary read and the write", async () => {
    // The same race the destination read already guards. `taxFormId` is NOT
    // NULL at the database, so the alternative is a constraint error.
    seed({ recordedCents: 1400 });
    let call = 0;
    db.editorTaxForm.findFirst.mockImplementation(async () => {
      call += 1;
      // First read (the summary) sees it; the re-read before the insert does
      // not.
      return call === 1 ? FILED_TAX_FORM : null;
    });
    const result = await requestEditorWithdrawal("ed_1");
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_TAX_FORM");
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("only a FILED form counts — a PENDING upload is not a certificate", async () => {
    seed({ recordedCents: 5000 });
    await getEditorWithdrawalSummary("ed_1");
    const where = db.editorTaxForm.findFirst.mock.calls[0][0].where;
    expect(where.status).toBe("FILED");
    expect(where.userId).toBe("ed_1");
  });

  it("the tax read is scoped to the editor's OWN rows", async () => {
    seed({ recordedCents: 5000 });
    await getEditorWithdrawalSummary("ed_2");
    for (const call of db.editorTaxForm.findFirst.mock.calls) {
      expect(call[0].where.userId).toBe("ed_2");
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE DISCORD GATE — the third hard refusal.
 *
 * Owner, 2026-08-14, verbatim: *"the editor should be forced to join the
 * discord … only if theyre on the discord they should be able to be paid out"*.
 *
 * The property that matters most is NOT "a non-member is refused" — that is the
 * easy half. It is that a refusal caused by OUR OWN missing bot token must not
 * be delivered to the editor as "you did not join". A false accusation attached
 * to somebody's pay is the specific failure this gate is designed around.
 */
describe("the Discord membership gate", () => {
  beforeEach(() => {
    // Comfortably over the floor and fully set up, so the ONLY thing being
    // tested below is the Discord answer.
    seed({ recordedCents: 5000 });
  });

  it("refuses an editor who is NOT in the guild", async () => {
    discordGate.current = { ...DISCORD_NOT_A_MEMBER };
    const result = await requestEditorWithdrawal("ed_1");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("NO_DISCORD");
    // DISTINCT from the two refusals it sits beside. If these ever collapsed
    // into one code the surface could not tell the editor what to do.
    expect(result.refusal).not.toBe("BELOW_MINIMUM");
    expect(result.refusal).not.toBe("NO_TAX_FORM");
    expect(result.error).toContain("Join the Ripple Discord");

    // ⛔ AND NOTHING WAS WRITTEN. No row, no commitment, no email.
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("ALLOWS an editor who IS in the guild, over the floor, with a form filed", async () => {
    discordGate.current = { ...DISCORD_MEMBER };
    db.editorWithdrawalRequest.create.mockResolvedValue({
      id: "wr_1",
      amountCents: 5000,
      status: "REQUESTED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-14T12:00:00Z"),
      settledAt: null,
      cancelledAt: null,
    });
    const result = await requestEditorWithdrawal("ed_1");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.request.amountCents).toBe(5000);
  });

  /**
   * ⛔ REGRESSION — LAUNCH BLOCKER 3: AN EDITOR WORKED, EARNED, AND COULD NEVER
   * BE PAID.
   *
   * ⚠️ IT IS A STRUCTURAL DEFECT, NOT A MISSING ENV VAR. Onboarding decided the
   * Discord step from `reason` while this file decided it from `discord.allowed`
   * — two predicates over ONE fact. They agree only when the answer is exactly
   * "member"; on every other answer the roadmap can read "all set" while the
   * payout refuses. The reachable reproduction is an INDETERMINATE answer
   * (`rate_limited` / `unreachable`), covered by the next test.
   *
   * A requirement for being paid MUST be enforced at onboarding. Proven by
   * construction in the `editorDiscordRequirement` block below.
   */

  /**
   * ⛔ REGRESSION — THE MONEY GATE FAILED OPEN ON A MISCONFIGURATION.
   *
   * ⬅️ THIS TEST ASSERTED THE OPPOSITE UNTIL 2026-08-29, and what it asserted
   * was the bug. It pinned `not_configured` ⇒ the withdrawal SUCCEEDS, on the
   * reasoning that a deployment with no bot token has no Discord requirement to
   * enforce. The reasoning has one fatal step: an unset env var and a WRONG env
   * var read identically from here, so a misconfiguration silently waived the
   * owner's rule (2026-08-14: *"only if theyre on the discord they should be
   * able to be paid out"*) for every editor, on every surface, saying so
   * nowhere. Production ran exactly that way — placeholder Discord config — so
   * the rule the owner asked for applied to nobody at all.
   *
   * The owner changed it: cash does not move on a guess. Note what does NOT
   * change — the editor is not accused (`DISCORD_UNVERIFIED`, never
   * `NO_DISCORD`), and they can still claim and deliver work; see
   * edit-request-discord-gate.test.ts.
   */
  it("REGRESSION: `not_configured` REFUSES the money — a misconfiguration must not waive the payout rule", async () => {
    discordGate.current = { ...DISCORD_NOT_CONFIGURED };
    db.editorWithdrawalRequest.create.mockClear();
    db.editorWithdrawalRequest.create.mockResolvedValue({
      id: "wr_1",
      amountCents: 5000,
      status: "REQUESTED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-14T12:00:00Z"),
      settledAt: null,
      cancelledAt: null,
    });
    const result = await requestEditorWithdrawal("ed_1");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    // ⛔ NOT an accusation: nobody told this editor they failed to join.
    expect(result.refusal).toBe("DISCORD_UNVERIFIED");
    expect(result.refusal).not.toBe("NO_DISCORD");
    expect(result.error).toMatch(/on our side|we're on it/i);
    expect(result.error).not.toMatch(/you (are not|aren't|haven't|have not)/i);
    expect(result.summary.discord.userActionable).toBe(false);
    // No row was written, and the button says so too.
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
    expect((await getEditorWithdrawalSummary("ed_1")).canRequest).toBe(false);
  });

  /**
   * ⛳ THE REACHABLE REPRODUCTION OF BLOCKER 3, on a FULLY CONFIGURED
   * deployment. `rate_limited` (Discord 429s our bot token) and `unreachable`
   * (Discord is down, or our egress is) need no missing env var and no operator
   * mistake — they happen. `bot_misconfigured` needs only a rotated token or
   * the bot removed from the guild.
   *
   * With blocker 1 fixed the editor is deliberately NOT blocked from working in
   * that state, so they claim, deliver and earn. That makes THIS the sentence
   * they meet at the end, and a flat `NO_DISCORD` here would tell somebody who
   * is in the server, and who has just done real labour, that they never joined.
   *
   * ⚠️ DIRECTION FLIPS HERE, AND IT IS DELIBERATE. Blockers 1 and 2 fail OPEN on
   * an indeterminate answer because the cost is a person briefly kept from work.
   * MONEY fails CLOSED: if the check is switched ON and we genuinely cannot tell
   * whether this editor is in the guild, we do not release cash.
   *
   * But the editor is NOT stranded silently and is NOT accused. A distinct
   * refusal (`DISCORD_UNVERIFIED`) carries the honest "this is on us, try again"
   * sentence.
   */
  it("REGRESSION (launch blocker 3): an INDETERMINATE answer fails CLOSED for money, but never says 'you did not join'", async () => {
    for (const reason of ["bot_misconfigured", "rate_limited", "unreachable"] as const) {
      db.editorWithdrawalRequest.create.mockClear();
      discordGate.current = discordUnverifiable(reason);
      const result = await requestEditorWithdrawal("ed_1");

      expect(result.ok, `reason=${reason} must not release money`).toBe(false);
      if (result.ok) throw new Error("unreachable");
      // NOT the definitive code. The editor did nothing wrong.
      expect(result.refusal, `reason=${reason}`).toBe("DISCORD_UNVERIFIED");
      expect(result.refusal).not.toBe("NO_DISCORD");
      // Names the situation and says it is ours.
      expect(result.error).toMatch(/on us|couldn't (check|reach)/i);
      // THE FALSE REASON MUST BE ABSENT, not merely softened.
      expect(result.error).not.toMatch(/you (are not|aren't|haven't|have not)/i);
      expect(result.error).not.toContain("Join the Ripple Discord with the account");
      expect(result.summary.discord.userActionable).toBe(false);
      expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
    }
  });

  it("REGRESSION (launch blocker 3): a DEFINITIVE refusal still stops the money, with the actionable sentence", async () => {
    for (const gate of [DISCORD_NOT_A_MEMBER, DISCORD_NOT_LINKED]) {
      db.editorWithdrawalRequest.create.mockClear();
      discordGate.current = { ...gate };
      const result = await requestEditorWithdrawal("ed_1");
      expect(result.ok, `reason=${gate.reason}`).toBe(false);
      if (result.ok) throw new Error("unreachable");
      expect(result.refusal, `reason=${gate.reason}`).toBe("NO_DISCORD");
      expect(result.summary.discord.userActionable).toBe(true);
      expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
    }
  });

  it("`canRequest` is FALSE while the gate is shut — the button must not lie", async () => {
    discordGate.current = { ...DISCORD_NOT_A_MEMBER };
    expect((await getEditorWithdrawalSummary("ed_1")).canRequest).toBe(false);
    discordGate.current = discordUnverifiable("unreachable");
    expect((await getEditorWithdrawalSummary("ed_1")).canRequest).toBe(false);
    discordGate.current = { ...DISCORD_MEMBER };
    expect((await getEditorWithdrawalSummary("ed_1")).canRequest).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛔ REGRESSION — LAUNCH BLOCKER 3, THE ANTI-DRIFT HALF.
 *
 * Onboarding and withdrawal must agree BY CONSTRUCTION about what Discord
 * answered — sharing the function, not sharing a comment. `editorDiscordRequirement`
 * is that function; both surfaces read it and nothing re-derives the split from
 * `reason`. What each surface then DOES with the verdict differs on purpose
 * (work fails open, money fails closed) and that is spelled out per row below.
 */
describe("editorDiscordRequirement — ONE predicate, both surfaces", () => {
  const CASES = [
    { reason: "member", allowed: true, requirement: "met" },
    // ⬅️ WAS "not_required" (money allowed) until the owner changed it 2026-08-29.
    { reason: "not_configured", allowed: false, requirement: "indeterminate" },
    { reason: "not_linked", allowed: false, requirement: "unmet" },
    { reason: "not_in_guild", allowed: false, requirement: "unmet" },
    { reason: "bot_misconfigured", allowed: false, requirement: "indeterminate" },
    { reason: "rate_limited", allowed: false, requirement: "indeterminate" },
    { reason: "unreachable", allowed: false, requirement: "indeterminate" },
  ] as const;

  it("classifies all seven membership answers, and the onboarding roadmap agrees", () => {
    for (const c of CASES) {
      const gate = { allowed: c.allowed, reason: c.reason } as const;
      expect(editorDiscordRequirement(gate), `reason=${c.reason}`).toBe(c.requirement);

      // THE SAME verdict drives the roadmap, so "all set" and "you may be paid"
      // cannot come apart the way they did on 2026-08-15.
      const roadmap = buildEditorOnboardingRoadmap({
        discord: { ...gate, message: "", joinUrl: "", actionLabel: "", userActionable: false },
        discordRequirement: editorDiscordRequirement(gate),
        hasDestination: true,
        paypalEmailMasked: null,
        usPerson: false,
        hasTaxForm: true,
        taxSatisfied: true,
      });
      // Onboarding blocks on, and ONLY on, a definitive refusal.
      expect(isEditorOnboardingComplete(roadmap), `reason=${c.reason}`).toBe(
        c.requirement !== "unmet",
      );
    }
  });

  /**
   * ⛔ THE WAIVER MUST NOT COME BACK (owner, 2026-08-29).
   *
   * `not_required` means MONEY ALLOWED. It is still in the type, because the
   * pure roadmap builder needs a way to say "this step does not apply" — but
   * nothing that reads a real Discord answer may ever produce it again. This is
   * the guard: it fails on the exact one-line edit that reintroduced the bug,
   * whatever reason a future author decides is harmless.
   */
  it("NEVER answers `not_required` for any membership answer — that is the money waiver", () => {
    for (const c of CASES) {
      expect(
        editorDiscordRequirement({ allowed: c.allowed, reason: c.reason }),
        `reason=${c.reason}: an unverifiable Discord must never waive the payout rule`,
      ).not.toBe("not_required");
    }
  });

  it("onboarding NEVER says 'all set' while withdrawal would refuse NO_DISCORD", async () => {
    // The exact shape of the launch blocker: a state where the roadmap is
    // complete but the money path calls the editor a non-member.
    for (const c of CASES) {
      const gate = { allowed: c.allowed, reason: c.reason } as const;
      const roadmap = buildEditorOnboardingRoadmap({
        discord: { ...gate, message: "", joinUrl: "", actionLabel: "", userActionable: false },
        discordRequirement: editorDiscordRequirement(gate),
        hasDestination: true,
        paypalEmailMasked: null,
        usPerson: false,
        hasTaxForm: true,
        taxSatisfied: true,
      });
      if (!isEditorOnboardingComplete(roadmap)) continue;
      expect(
        editorDiscordRequirement(gate),
        `reason=${c.reason}: onboarding says done, so payout must not call them a non-member`,
      ).not.toBe("unmet");
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE EDITOR CHOOSES THE AMOUNT (owner 2026-08-14: *"also allow them to choose
 * the amount the editor can withdrawl"*).
 *
 * Four rules, all enforced on the SERVER against a balance re-read from the
 * database: the floor still applies to the AMOUNT, the ceiling is the derived
 * balance, the precision is two decimal places, and nothing is rounded.
 */
describe("parseWithdrawalAmountCredits — a human's number becomes money", () => {
  it("reads whole credits, one decimal place, and two", () => {
    expect(parseWithdrawalAmountCredits("15")).toEqual({ ok: true, cents: 1500 });
    // ⚠️ ".5" IS FIFTY CENTS, NOT FIVE. Getting this backwards is a 10x error.
    expect(parseWithdrawalAmountCredits("15.5")).toEqual({ ok: true, cents: 1550 });
    expect(parseWithdrawalAmountCredits("15.50")).toEqual({ ok: true, cents: 1550 });
    expect(parseWithdrawalAmountCredits(" 15.05 ")).toEqual({ ok: true, cents: 1505 });
  });

  it("REFUSES a third decimal place instead of rounding it", () => {
    const parsed = parseWithdrawalAmountCredits("10.005");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("unreachable");
    expect(parsed.error).toContain("two decimal places");
    // Non-vacuity, and the whole reason this is a refusal rather than a round:
    // the float route does not even produce an exact half-cent to round, so
    // "just round it" silently picks a direction from IEEE-754 noise rather
    // than from any rule anybody wrote down.
    expect(Number("10.005") * 100).not.toBe(1000.5);
  });

  it("refuses everything that is not a plain positive decimal", () => {
    for (const bad of ["", "  ", "-5", "1e3", "12,50", "Infinity", "NaN", "$15", "15.", "abc"]) {
      expect(parseWithdrawalAmountCredits(bad).ok, bad).toBe(false);
    }
    // A NUMBER is refused too: by the time one exists it has been through a
    // float, and this lane does not launder floats.
    expect(parseWithdrawalAmountCredits(15).ok).toBe(false);
    expect(parseWithdrawalAmountCredits(null).ok).toBe(false);
  });
});

describe("a PARTIAL withdrawal", () => {
  /** 40 credits recorded, nothing committed. */
  function withForty() {
    seed({ recordedCents: 4000 });
    db.editorWithdrawalRequest.create.mockResolvedValue({
      id: "wr_1",
      amountCents: 1500,
      status: "REQUESTED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-14T12:00:00Z"),
      settledAt: null,
      cancelledAt: null,
    });
  }

  it("an editor holding 40 credits can ask for 15", async () => {
    withForty();
    const result = await requestEditorWithdrawal("ed_1", { amountCredits: "15" });
    expect(result.ok).toBe(true);
    // THE COMMITTED FIGURE IS WHAT THEY TYPED, not the balance.
    expect(db.editorWithdrawalRequest.create.mock.calls[0][0].data.amountCents).toBe(
      1500,
    );
  });

  it("their balance drops to 25 only ONCE THE OWNER HAS PAID the 15", async () => {
    // ⚠️ THE DROP IS ON APPROVAL, NOT ON REQUEST (owner 2026-08-28). While the
    // 15 is merely REQUESTED the balance still reads 40; this fixture is the
    // state AFTER the owner ran `/paid`, so the 15 is SETTLED and gone for good.
    seed({ recordedCents: 4000, settledCents: 1500 });
    const summary = await getEditorWithdrawalSummary("ed_1");
    expect(summary.availableCents).toBe(2500);
    expect(summary.availableCredits).toBe("25.00");
  });

  it("refuses 3 credits — the FLOOR applies to the AMOUNT, not just the balance", async () => {
    withForty();
    const result = await requestEditorWithdrawal("ed_1", { amountCredits: "3" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("BELOW_MINIMUM");
    // ⚠️ AND IT SAYS WHICH THING IS SHORT. This editor has plenty; telling them
    // "you have 3.00, 7.00 more to go" would be false — they have 40.
    // 2026-10-23 ruling: editor-side money reads in dollars.
    expect(result.error).toContain("The smallest withdrawal is $10.00");
    expect(result.error).toContain("40.00");
    expect(result.error).not.toContain("more to go");
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("still says 'more to go' when it is the BALANCE that is short", async () => {
    seed({ recordedCents: 700 });
    const result = await requestEditorWithdrawal("ed_1");
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("BELOW_MINIMUM");
    expect(result.error).toContain("more to go");
  });

  it("refuses 50 with 40 available — the CEILING is the derived balance", async () => {
    withForty();
    const result = await requestEditorWithdrawal("ed_1", { amountCredits: "50" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("ABOVE_AVAILABLE");
    expect(result.error).toContain("50.00");
    expect(result.error).toContain("40.00");
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("refuses 10.005 on PRECISION — it is not rounded to 10.00", async () => {
    withForty();
    const result = await requestEditorWithdrawal("ed_1", { amountCredits: "10.005" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("INVALID_AMOUNT");
    expect(db.editorWithdrawalRequest.create).not.toHaveBeenCalled();
  });

  it("⚠️ TWO PARTIALS CANNOT TOGETHER EXCEED THE ORIGINAL BALANCE", async () => {
    // First: 15 of 40, asked for and then SETTLED by the owner, so no request
    // is OPEN — and a SETTLED amount stays subtracted forever, so the ceiling
    // for the second ask is 25, not 40. Asking for 30 is refused.
    seed({ recordedCents: 4000, settledCents: 1500 });
    const second = await requestEditorWithdrawal("ed_1", { amountCredits: "30" });
    expect(second.ok).toBe(false);
    if (second.ok) throw new Error("unreachable");
    expect(second.refusal).toBe("ABOVE_AVAILABLE");
    expect(second.summary.availableCents).toBe(2500);
    // 25 — everything that is left — IS allowed.
    db.editorWithdrawalRequest.create.mockResolvedValue({
      id: "wr_2",
      amountCents: 2500,
      status: "REQUESTED",
      paypalEmailMasked: "ed****@example.com",
      requestedAt: new Date("2026-08-14T13:00:00Z"),
      settledAt: null,
      cancelledAt: null,
    });
    expect((await requestEditorWithdrawal("ed_1", { amountCredits: "25" })).ok).toBe(true);
    // 15 + 25 = 40. The original balance, never a cent more.
    expect(db.editorWithdrawalRequest.create.mock.calls[0][0].data.amountCents).toBe(
      2500,
    );
  });

  it("a SECOND OPEN request is still refused — one at a time is the DB's rule", async () => {
    // The partial-amount feature does NOT relax the partial unique index. An
    // editor who asks for 15 of 40 waits for it to be paid or cancelled before
    // asking for the rest, and is told so.
    seed({
      recordedCents: 4000,
      settledCents: 0,
      openRequest: {
        id: "wr_1",
        amountCents: 1500,
        status: "REQUESTED",
        paypalEmailMasked: "ed****@example.com",
        requestedAt: new Date("2026-08-14T12:00:00Z"),
        settledAt: null,
        cancelledAt: null,
      },
    });
    const result = await requestEditorWithdrawal("ed_1", { amountCredits: "25" });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toBe("ALREADY_OPEN");
    expect(result.error).toContain("ask for the rest");
  });
});
