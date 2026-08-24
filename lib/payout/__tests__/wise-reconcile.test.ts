/**
 * Phase F — cursor-based oldest-first Wise reconciliation (spec §3.4, §5, gap G10).
 *
 * Seam-level tests against an in-memory, DB-shaped prisma engine (so the keyset
 * cursor / oldest-first / budget / wrap semantics are exercised for REAL, not just
 * asserted on a call argument), with the Wise status poll (getWiseTransferStatus),
 * the alert recorder (recordAlert), and the reservation release (releaseReservation)
 * mocked. Terminal-state CLASSIFICATION uses the REAL, unmocked
 * mapWiseStateToPaymentStatus / isWiseReversalState from wise-webhook — the single
 * source of truth the batch + webhook already share — so the reconciler can never
 * drift from them.
 *
 * Determinism: injected `now`, fixed row seeds, NO wall-clock sleeps.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

// ─── In-memory prisma engine ────────────────────────────────────────────────
// Lives inside vi.hoisted so the hoisted vi.mock factory can bind to it. The
// engine implements ONLY the query shapes the reconciler emits (documented in
// each method) and honors the exact operators used: equality, {not:null},
// {in}, {notIn}, {gt}/{lt}, {startsWith}, a to-one `payCycle` relation filter,
// and a top-level OR (the keyset clause). beforeEach resets the store in place.
const H = vi.hoisted(() => {
  interface Store {
    payments: Map<string, Record<string, unknown>>;
    cursors: Map<string, { sweepName: string; cursor: string | null }>;
    reservations: Array<Record<string, unknown>>;
    cycles: Map<string, Record<string, unknown>>;
    integrations: Map<string, Record<string, unknown>>;
  }
  const store: Store = {
    payments: new Map(),
    cursors: new Map(),
    reservations: [],
    cycles: new Map(),
    integrations: new Map(),
  };

  const asTime = (v: unknown): number =>
    v instanceof Date ? v.getTime() : typeof v === "number" ? v : NaN;

  function matchScalar(value: unknown, cond: unknown): boolean {
    if (cond === null) return value === null || value === undefined;
    if (
      cond !== null &&
      typeof cond === "object" &&
      !(cond instanceof Date) &&
      !Array.isArray(cond)
    ) {
      const c = cond as Record<string, unknown>;
      let ok = true;
      if ("not" in c) {
        ok = ok && (c.not === null ? value !== null && value !== undefined : value !== c.not);
      }
      if ("in" in c) ok = ok && (c.in as unknown[]).includes(value);
      if ("notIn" in c) ok = ok && !(c.notIn as unknown[]).includes(value);
      if ("gt" in c) ok = ok && asTime(value) > asTime(c.gt);
      if ("gte" in c) ok = ok && asTime(value) >= asTime(c.gte);
      if ("lt" in c) ok = ok && asTime(value) < asTime(c.lt);
      if ("lte" in c) ok = ok && asTime(value) <= asTime(c.lte);
      if ("startsWith" in c) ok = ok && String(value).startsWith(c.startsWith as string);
      return ok;
    }
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    return value === cond;
  }

  function matchWhere(row: Record<string, unknown> | undefined, where: unknown): boolean {
    if (!where || typeof where !== "object") return true;
    if (!row) return false;
    for (const [key, cond] of Object.entries(where as Record<string, unknown>)) {
      if (key === "OR") {
        if (!(cond as unknown[]).some((c) => matchWhere(row, c))) return false;
      } else if (key === "AND") {
        if (!(cond as unknown[]).every((c) => matchWhere(row, c))) return false;
      } else if (key === "payCycle") {
        const cycle = store.cycles.get(row.payCycleId as string);
        if (!matchWhere(cycle, cond)) return false;
      } else {
        if (!matchScalar(row[key], cond)) return false;
      }
    }
    return true;
  }

  function sortRows(
    rows: Record<string, unknown>[],
    orderBy?: Array<Record<string, "asc" | "desc">>,
  ): Record<string, unknown>[] {
    if (!orderBy) return rows;
    return [...rows].sort((a, b) => {
      for (const clause of orderBy) {
        const [field, dir] = Object.entries(clause)[0];
        const av = a[field];
        const bv = b[field];
        let cmp: number;
        if (av instanceof Date || bv instanceof Date) cmp = asTime(av) - asTime(bv);
        else cmp = String(av) < String(bv) ? -1 : String(av) > String(bv) ? 1 : 0;
        if (cmp !== 0) return dir === "desc" ? -cmp : cmp;
      }
      return 0;
    });
  }

  const prisma = {
    paymentIntegration: {
      // findFirst({ where:{ brandId, provider:"WISE" }, select:{ wiseLive:true } })
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const row = store.integrations.get(where.brandId as string);
        if (!row) return null;
        return { wiseLive: row.wiseLive };
      }),
    },
    wiseReconciliationCursor: {
      findUnique: vi.fn(async ({ where }: { where: { sweepName: string } }) => {
        return store.cursors.get(where.sweepName) ?? null;
      }),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { sweepName: string };
          create: { sweepName: string; cursor: string | null };
          update: { cursor: string | null };
        }) => {
          const existing = store.cursors.get(where.sweepName);
          if (existing) {
            existing.cursor = update.cursor;
            return existing;
          }
          const row = { sweepName: create.sweepName, cursor: create.cursor };
          store.cursors.set(where.sweepName, row);
          return row;
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: { sweepName: unknown } }) => {
        let count = 0;
        for (const key of [...store.cursors.keys()]) {
          if (matchScalar(key, (where as { sweepName: unknown }).sweepName)) {
            store.cursors.delete(key);
            count++;
          }
        }
        return { count };
      }),
    },
    payment: {
      findMany: vi.fn(
        async ({
          where,
          orderBy,
          take,
        }: {
          where?: unknown;
          orderBy?: Array<Record<string, "asc" | "desc">>;
          take?: number;
        }) => {
          let rows = [...store.payments.values()].filter((r) => matchWhere(r, where));
          rows = sortRows(rows, orderBy);
          if (typeof take === "number") rows = rows.slice(0, take);
          // Return shallow clones so callers can't mutate the store directly.
          return rows.map((r) => ({ ...r }));
        },
      ),
      updateMany: vi.fn(
        async ({ where, data }: { where?: unknown; data: Record<string, unknown> }) => {
          let count = 0;
          for (const r of store.payments.values()) {
            if (matchWhere(r, where)) {
              Object.assign(r, data);
              count++;
            }
          }
          return { count };
        },
      ),
      count: vi.fn(async ({ where }: { where?: unknown }) => {
        return [...store.payments.values()].filter((r) => matchWhere(r, where)).length;
      }),
    },
    payCycle: {
      updateMany: vi.fn(
        async ({ where, data }: { where?: unknown; data: Record<string, unknown> }) => {
          let count = 0;
          for (const c of store.cycles.values()) {
            if (matchWhere(c, where)) {
              Object.assign(c, data);
              count++;
            }
          }
          return { count };
        },
      ),
    },
    wiseSpendReservation: {
      findMany: vi.fn(async ({ where }: { where?: unknown }) => {
        return store.reservations.filter((r) => matchWhere(r, where)).map((r) => ({ ...r }));
      }),
    },
  };

  return {
    store,
    prisma,
    getStatus: vi.fn(),
    recordAlert: vi.fn(async (..._a: unknown[]) => undefined),
    release: vi.fn(async (..._a: unknown[]) => undefined),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: H.prisma }));
vi.mock("@/lib/payout/wise-payouts", () => ({
  getWiseTransferStatus: (...a: unknown[]) => H.getStatus(...a),
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => H.recordAlert(...a),
  }),
);
vi.mock("@/lib/payout/wise-spend-reservation", () => ({
  releaseReservation: (...a: unknown[]) => H.release(...a),
}));
// wise-webhook (imported for the REAL classifiers) transitively imports
// notification-service; stub it so no queue/redis loads under test.
vi.mock("@/lib/notification-service", () => ({ createNotification: vi.fn() }));

import {
  runWiseTrackPayoutsSweeps,
  runWiseStrandRecoverySweeps,
} from "@/lib/payout/wise-reconcile";

// ─── Seed helpers ────────────────────────────────────────────────────────────
const NOW = new Date("2026-07-22T12:00:00.000Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

interface PayRow {
  id: string;
  brandId?: string;
  payCycleId?: string | null;
  provider?: string;
  status?: string;
  providerPayoutId?: string | null;
  providerEnvironment?: string | null;
  wiseEligibleAtClose?: boolean;
  createdAt?: Date;
  /** When the row was claimed SENT — the age basis for the 6h stuck alert. */
  sentAt?: Date | null;
}

function seedPayment(p: PayRow) {
  H.store.payments.set(p.id, {
    id: p.id,
    brandId: p.brandId ?? "brand-1",
    payCycleId: p.payCycleId ?? null,
    provider: p.provider ?? "WISE",
    status: p.status ?? "SENT",
    providerPayoutId: p.providerPayoutId === undefined ? "5001" : p.providerPayoutId,
    providerEnvironment: p.providerEnvironment === undefined ? "SANDBOX" : p.providerEnvironment,
    wiseEligibleAtClose: p.wiseEligibleAtClose ?? true,
    confirmedAt: null,
    failureReason: null,
    createdAt: p.createdAt ?? ago(6 * HOUR),
    sentAt: p.sentAt ?? null,
  });
}

function seedCycle(id: string, over: Record<string, unknown> = {}) {
  H.store.cycles.set(id, {
    id,
    status: "CLOSED",
    payoutRoute: "WISE_BATCH",
    paidAt: null,
    ...over,
  });
}

function seedIntegration(brandId: string, wiseLive: boolean) {
  H.store.integrations.set(brandId, { brandId, wiseLive });
}

function seedReservation(over: Record<string, unknown>) {
  H.store.reservations.push({
    id: `res-${H.store.reservations.length + 1}`,
    brandId: "brand-1",
    payCycleId: null,
    paymentId: null,
    state: "COMMITTED",
    ...over,
  });
}

const alertsWith = (pred: (a: Record<string, unknown>) => boolean) =>
  H.recordAlert.mock.calls.map((c) => c[0] as Record<string, unknown>).filter(pred);
const alertsCode = (code: string) => alertsWith((a) => a.code === code);
const alertsEntityType = (t: string) => alertsWith((a) => a.entityType === t);

beforeEach(() => {
  vi.clearAllMocks();
  H.store.payments.clear();
  H.store.cursors.clear();
  H.store.reservations.length = 0;
  H.store.cycles.clear();
  H.store.integrations.clear();
  delete process.env.PAYMENT_MODE;
  // Default: connected sandbox integration (matches the default SANDBOX seed env).
  seedIntegration("brand-1", false);
  // Default poll returns a benign non-terminal state (no confirm, no miss).
  H.getStatus.mockResolvedValue({ status: "processing" });
});

afterEach(() => {
  delete process.env.PAYMENT_MODE;
});

// ─── 1. SENT-confirm cursor: oldest-first, budget bound, persist/resume/wrap ──
describe("track-payouts SENT-confirm cursor", () => {
  it("visits oldest-first, bounded by budget, then resumes past the cursor and wraps", async () => {
    // Six SENT rows, createdAt ascending p1..p6. Poll stays non-terminal so no row
    // leaves the SENT set — the ONLY thing that advances is the cursor.
    for (let i = 1; i <= 6; i++) {
      seedPayment({ id: `p${i}`, createdAt: ago((7 - i) * HOUR) });
    }
    H.getStatus.mockResolvedValue({ status: "processing" });

    const r1 = await runWiseTrackPayoutsSweeps({ budget: 2, now: NOW });
    expect(r1.sentConfirm.visited).toEqual(["p1", "p2"]); // oldest first
    expect(r1.sentConfirm.wrapped).toBe(false);
    // Cursor persisted at p2.
    const cur1 = H.store.cursors.get("track-payouts:sent-confirm")?.cursor;
    expect(cur1).toContain("p2");

    const r2 = await runWiseTrackPayoutsSweeps({ budget: 2, now: NOW });
    expect(r2.sentConfirm.visited).toEqual(["p3", "p4"]); // resumes past cursor

    const r3 = await runWiseTrackPayoutsSweeps({ budget: 2, now: NOW });
    expect(r3.sentConfirm.visited).toEqual(["p5", "p6"]);

    // p6 was the last row — the next fetch finds nothing past the cursor, so the
    // sweep WRAPS to the start (cursor cleared) — no row is ever starved (G10).
    const r4 = await runWiseTrackPayoutsSweeps({ budget: 2, now: NOW });
    expect(r4.sentConfirm.wrapped).toBe(true);
    expect(H.store.cursors.get("track-payouts:sent-confirm")?.cursor).toBeNull();

    // And the sweep AFTER a wrap starts over from the oldest again.
    const r5 = await runWiseTrackPayoutsSweeps({ budget: 2, now: NOW });
    expect(r5.sentConfirm.visited).toEqual(["p1", "p2"]);
  });

  it("wraps within the same sweep when it reaches the end (fetched < budget)", async () => {
    seedPayment({ id: "a1", createdAt: ago(5 * HOUR) });
    seedPayment({ id: "a2", createdAt: ago(4 * HOUR) });
    const r = await runWiseTrackPayoutsSweeps({ budget: 10, now: NOW });
    expect(r.sentConfirm.visited).toEqual(["a1", "a2"]);
    expect(r.sentConfirm.wrapped).toBe(true);
    expect(H.store.cursors.get("track-payouts:sent-confirm")?.cursor).toBeNull();
  });
});

// ─── 2. Terminal classification (exactly like the batch/webhook) ─────────────
describe("track-payouts terminal classification", () => {
  it("COMPLETED (outgoing_payment_sent) → CONFIRMED with confirmedAt", async () => {
    seedPayment({ id: "p1" });
    H.getStatus.mockResolvedValue({ status: "outgoing_payment_sent" });
    const r = await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(r.sentConfirm.confirmed).toEqual(["p1"]);
    const row = H.store.payments.get("p1")!;
    expect(row.status).toBe("CONFIRMED");
    expect(row.confirmedAt).toEqual(NOW);
  });

  it("definitive reject (funds_refunded) → FAILED", async () => {
    seedPayment({ id: "p1" });
    H.getStatus.mockResolvedValue({ status: "funds_refunded" });
    const r = await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(r.sentConfirm.failed).toEqual(["p1"]);
    expect(H.store.payments.get("p1")!.status).toBe("FAILED");
  });

  it("ambiguous non-terminal (processing) NEVER flips state — stays SENT", async () => {
    seedPayment({ id: "p1" });
    H.getStatus.mockResolvedValue({ status: "processing" });
    const r = await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(r.sentConfirm.confirmed).toEqual([]);
    expect(r.sentConfirm.failed).toEqual([]);
    expect(H.store.payments.get("p1")!.status).toBe("SENT");
  });

  it("unknown/unmapped state NEVER flips state — stays SENT (never guessed)", async () => {
    seedPayment({ id: "p1" });
    H.getStatus.mockResolvedValue({ status: "some_unknown_state_wise_invented" });
    await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(H.store.payments.get("p1")!.status).toBe("SENT");
  });
});

// ─── 2b. The created-but-UNFUNDED case: 6h stuck alert ───────────────────────
// A transfer created but never FUNDED (the emergency stop flipping OFF between
// create and fund, or an AMBIGUOUS fund outcome) is reported by Wise as
// `incoming_payment_waiting` — a KNOWN non-terminal state that maps back to SENT
// forever — and emits NO webhook. Nothing can resolve it automatically, so this
// alert is the only operator signal that exists for it.
describe("track-payouts stuck-nonterminal (created-but-unfunded) alert", () => {
  it("alerts for MANUAL reconciliation when a row sits non-terminal past 6h", async () => {
    seedPayment({ id: "p1", sentAt: ago(7 * HOUR) });
    H.getStatus.mockResolvedValue({ status: "incoming_payment_waiting" });

    const r = await runWiseTrackPayoutsSweeps({ now: NOW });

    expect(r.sentConfirm.stuckAlerted).toEqual(["p1"]);
    const a = alertsEntityType("wise-payment-stuck");
    expect(a).toHaveLength(1);
    expect(a[0].code).toBe("WISE_BATCH_SENT_STUCK_NONTERMINAL");
    expect(a[0].entityId).toBe("p1");
    expect(a[0].severity).toBe("ERROR");
    // The operator must be told this needs hands — no backstop will fix it.
    expect(String(a[0].message)).toContain("MANUAL RECONCILIATION REQUIRED");
    // Alert-only: the money state is never guessed.
    expect(H.store.payments.get("p1")!.status).toBe("SENT");
  });

  it("does NOT alert before the 6h threshold", async () => {
    seedPayment({ id: "p1", sentAt: ago(5 * HOUR) });
    H.getStatus.mockResolvedValue({ status: "incoming_payment_waiting" });

    const r = await runWiseTrackPayoutsSweeps({ now: NOW });

    expect(r.sentConfirm.stuckAlerted).toEqual([]);
    expect(alertsEntityType("wise-payment-stuck")).toHaveLength(0);
    expect(H.store.payments.get("p1")!.status).toBe("SENT");
  });

  it("falls back to createdAt when sentAt was never stamped", async () => {
    seedPayment({ id: "p1", sentAt: null, createdAt: ago(9 * HOUR) });
    H.getStatus.mockResolvedValue({ status: "processing" });

    const r = await runWiseTrackPayoutsSweeps({ now: NOW });

    expect(r.sentConfirm.stuckAlerted).toEqual(["p1"]);
  });

  it("never alerts a row that reaches a TERMINAL state — it is settled instead", async () => {
    seedPayment({ id: "p1", sentAt: ago(30 * HOUR) });
    H.getStatus.mockResolvedValue({ status: "outgoing_payment_sent" });

    const r = await runWiseTrackPayoutsSweeps({ now: NOW });

    expect(r.sentConfirm.confirmed).toEqual(["p1"]);
    expect(r.sentConfirm.stuckAlerted).toEqual([]);
    expect(alertsEntityType("wise-payment-stuck")).toHaveLength(0);
    expect(H.store.payments.get("p1")!.status).toBe("CONFIRMED");
  });
});

// ─── 3. Poll-failure threshold: deduped + cause-classified ───────────────────
describe("track-payouts poll-failure threshold alert", () => {
  it("null poll emits ONE deduped null-status alert only at the 3rd consecutive miss", async () => {
    seedPayment({ id: "p1" });
    H.getStatus.mockResolvedValue(null); // poll returns null every visit

    await runWiseTrackPayoutsSweeps({ now: NOW });
    await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(alertsEntityType("wise-poll-null")).toHaveLength(0); // not before threshold

    await runWiseTrackPayoutsSweeps({ now: NOW }); // 3rd consecutive miss
    const a = alertsEntityType("wise-poll-null");
    expect(a).toHaveLength(1);
    expect(a[0].code).toBe("WISE_BATCH_SENT_STUCK_NONTERMINAL");
    expect(a[0].entityId).toBe("p1");

    // Further misses do NOT re-emit — a single deduped incident.
    await runWiseTrackPayoutsSweeps({ now: NOW });
    await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(alertsEntityType("wise-poll-null")).toHaveLength(1);
    // Row was never mutated — never silently stranded, never guessed.
    expect(H.store.payments.get("p1")!.status).toBe("SENT");
  });

  it("a successful poll before the threshold RESETS the consecutive-miss counter", async () => {
    seedPayment({ id: "p1" });
    H.getStatus.mockResolvedValueOnce(null);
    H.getStatus.mockResolvedValueOnce(null);
    H.getStatus.mockResolvedValueOnce({ status: "processing" }); // success (valid state) resets
    H.getStatus.mockResolvedValue(null);

    for (let i = 0; i < 4; i++) await runWiseTrackPayoutsSweeps({ now: NOW });
    // Misses were 1,2, reset, 1, 1 — never 3 consecutive, so no alert.
    expect(alertsEntityType("wise-poll-null")).toHaveLength(0);
  });

  it("malformed (non-numeric) providerPayoutId → malformed-id alert, no poll", async () => {
    seedPayment({ id: "p1", providerPayoutId: "not-a-number" });
    for (let i = 0; i < 3; i++) await runWiseTrackPayoutsSweeps({ now: NOW });
    const a = alertsEntityType("wise-poll-malformed-id");
    expect(a).toHaveLength(1);
    expect(a[0].code).toBe("WISE_BATCH_SENT_NO_TRANSFER_ID");
    expect(a[0].entityId).toBe("p1");
    // A malformed id can never be polled.
    expect(H.getStatus).not.toHaveBeenCalled();
  });
});

// ─── 4. Env-scoped polling ───────────────────────────────────────────────────
describe("env-scoped polling", () => {
  it("a SANDBOX row is polled in sandbox even after a 'live reconnect' (app still sandbox)", async () => {
    // Brand reconnected with wiseLive=true, but PAYMENT_MODE is still sandbox
    // (phase-1 dark deploy) → effective env is SANDBOX, matching the row → poll runs.
    seedIntegration("brand-1", true);
    delete process.env.PAYMENT_MODE;
    seedPayment({ id: "p1", providerEnvironment: "SANDBOX" });
    H.getStatus.mockResolvedValue({ status: "outgoing_payment_sent" });

    const r = await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(H.getStatus).toHaveBeenCalledWith("brand-1", 5001);
    expect(r.sentConfirm.confirmed).toEqual(["p1"]);
  });

  it("a SANDBOX row under a LIVE effective env is NOT polled — env-mismatch alert", async () => {
    seedIntegration("brand-1", true);
    process.env.PAYMENT_MODE = "live"; // effective env now LIVE
    seedPayment({ id: "p1", providerEnvironment: "SANDBOX" });

    for (let i = 0; i < 3; i++) await runWiseTrackPayoutsSweeps({ now: NOW });
    const a = alertsEntityType("wise-poll-env-mismatch");
    expect(a).toHaveLength(1);
    expect(a[0].entityId).toBe("p1");
    // A row in the wrong env is NEVER polled against the wrong Wise environment.
    expect(H.getStatus).not.toHaveBeenCalled();
    // And never mutated.
    expect(H.store.payments.get("p1")!.status).toBe("SENT");
  });
});

// ─── 5. Reversal backstop ────────────────────────────────────────────────────
describe("track-payouts reversal backstop", () => {
  it("a CONFIRMED row now showing funds_refunded → alert, NO status mutation", async () => {
    seedPayment({ id: "p1", status: "CONFIRMED" });
    H.getStatus.mockResolvedValue({ status: "funds_refunded" });
    const r = await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(r.reversalBackstop.reversedAlerted).toEqual(["p1"]);
    const a = alertsCode("WISE_PAYOUT_REVERSED_POST_CONFIRM");
    expect(a).toHaveLength(1);
    expect(a[0].entityId).toBe("p1");
    // Reversal accounting is an owner decision — the row is LEFT CONFIRMED.
    expect(H.store.payments.get("p1")!.status).toBe("CONFIRMED");
  });

  it("a CONFIRMED row still delivered (outgoing_payment_sent) raises no reversal alert", async () => {
    seedPayment({ id: "p1", status: "CONFIRMED" });
    H.getStatus.mockResolvedValue({ status: "outgoing_payment_sent" });
    await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(alertsCode("WISE_PAYOUT_REVERSED_POST_CONFIRM")).toHaveLength(0);
  });
});

// ─── 6. Reservation release (fail-closed) ────────────────────────────────────
describe("reservation release", () => {
  it("releases the cycle hold ONLY when every covered row is terminal", async () => {
    seedCycle("cyc-1");
    // Two covered rows; one confirms this sweep, the OTHER stays SENT → partial.
    seedPayment({ id: "p1", payCycleId: "cyc-1", createdAt: ago(6 * HOUR) });
    seedPayment({ id: "p2", payCycleId: "cyc-1", createdAt: ago(5 * HOUR) });
    seedReservation({ payCycleId: "cyc-1", paymentId: null, state: "COMMITTED" });
    // p1 confirms; p2 stays non-terminal.
    H.getStatus.mockImplementation(async (_b: string, id: number) =>
      id === 5001 ? { status: "outgoing_payment_sent" } : { status: "processing" },
    );
    H.store.payments.get("p2")!.providerPayoutId = "6002";

    await runWiseTrackPayoutsSweeps({ now: NOW });
    // Partial coverage → hold KEPT (fail closed).
    expect(H.release).not.toHaveBeenCalled();

    // Now p2 confirms too → full coverage → release.
    H.getStatus.mockResolvedValue({ status: "outgoing_payment_sent" });
    await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(H.release).toHaveBeenCalledWith("res-1");
  });

  it("releases a manual paymentId-keyed reservation when its payment goes terminal", async () => {
    // Manual Pay-Now: reservation keyed by paymentId, payCycleId null.
    seedPayment({ id: "pm", payCycleId: null });
    seedReservation({ payCycleId: null, paymentId: "pm", state: "COMMITTED" });
    H.getStatus.mockResolvedValue({ status: "outgoing_payment_sent" });
    await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(H.release).toHaveBeenCalledWith("res-1");
  });
});

// ─── 7. PAID rollup CAS ──────────────────────────────────────────────────────
describe("cycle PAID rollup", () => {
  it("does NOT set PAID while any payable row is non-terminal", async () => {
    seedCycle("cyc-1");
    seedPayment({ id: "p1", payCycleId: "cyc-1", createdAt: ago(6 * HOUR) });
    seedPayment({ id: "p2", payCycleId: "cyc-1", providerPayoutId: "6002", createdAt: ago(5 * HOUR) });
    // Only p1 confirms; p2 stays SENT.
    H.getStatus.mockImplementation(async (_b: string, id: number) =>
      id === 5001 ? { status: "outgoing_payment_sent" } : { status: "processing" },
    );
    await runWiseTrackPayoutsSweeps({ now: NOW });
    expect(H.store.cycles.get("cyc-1")!.status).toBe("CLOSED");
    expect(H.store.cycles.get("cyc-1")!.paidAt).toBeNull();
  });

  it("sets CLOSED → PAID exactly once when every payable row is terminal, idempotent", async () => {
    seedCycle("cyc-1");
    seedPayment({ id: "p1", payCycleId: "cyc-1", createdAt: ago(6 * HOUR) });
    seedPayment({ id: "p2", payCycleId: "cyc-1", providerPayoutId: "6002", status: "FAILED", createdAt: ago(5 * HOUR) });
    // p1 confirms; p2 already terminal (FAILED) → after this sweep the cycle is fully terminal.
    H.getStatus.mockResolvedValue({ status: "outgoing_payment_sent" });

    await runWiseTrackPayoutsSweeps({ now: NOW });
    const cyc = H.store.cycles.get("cyc-1")!;
    expect(cyc.status).toBe("PAID");
    expect(cyc.paidAt).toEqual(NOW);

    // A second sweep is a no-op CAS (already PAID; no rows to confirm).
    const before = H.prisma.payCycle.updateMany.mock.calls.length;
    await runWiseTrackPayoutsSweeps({ now: new Date(NOW.getTime() + HOUR) });
    const paidWrites = H.prisma.payCycle.updateMany.mock.calls
      .slice(before)
      .filter((c) => (c[0] as { data: { status?: string } }).data.status === "PAID");
    // The CAS guard (status:CLOSED) matches nothing now → zero effective PAID writes.
    for (const call of paidWrites) {
      // still guarded on CLOSED so it can't re-stamp
      expect((call[0] as { where: { status?: string } }).where.status).toBe("CLOSED");
    }
    expect(cyc.paidAt).toEqual(NOW); // unchanged
  });
});

// ─── 8. Strand-recovery sweeps ───────────────────────────────────────────────
describe("strand-recovery", () => {
  it("alerts (per cycle) PENDING/APPROVED rows on a CLOSED WISE_BATCH cycle with no transfer id", async () => {
    seedCycle("cyc-1");
    seedPayment({
      id: "p1",
      payCycleId: "cyc-1",
      status: "PENDING",
      providerPayoutId: null,
      createdAt: ago(3 * HOUR),
    });
    const r = await runWiseStrandRecoverySweeps({ now: NOW });
    expect(r.missedDispatch.alertedCycles).toEqual(["cyc-1"]);
    const a = alertsCode("WISE_BATCH_STRAND_DETECTED");
    expect(a).toHaveLength(1);
    expect(a[0].entityType).toBe("wise-cycle");
    expect(a[0].entityId).toBe("cyc-1");
    // NEVER auto-pays — the row is untouched.
    expect(H.store.payments.get("p1")!.status).toBe("PENDING");
  });

  it("alerts (per payment) SENT rows whose transfer id was never persisted", async () => {
    seedPayment({ id: "p1", status: "SENT", providerPayoutId: null, createdAt: ago(3 * HOUR) });
    const r = await runWiseStrandRecoverySweeps({ now: NOW });
    expect(r.sentNullId.alertedPayments).toEqual(["p1"]);
    const a = alertsCode("WISE_BATCH_SENT_NO_TRANSFER_ID");
    expect(a).toHaveLength(1);
    expect(a[0].entityType).toBe("wise-payment");
    expect(a[0].entityId).toBe("p1");
    expect(H.store.payments.get("p1")!.status).toBe("SENT");
  });

  it("does NOT flag a freshly-closed row inside the grace window", async () => {
    seedCycle("cyc-1");
    seedPayment({
      id: "p1",
      payCycleId: "cyc-1",
      status: "PENDING",
      providerPayoutId: null,
      createdAt: ago(60_000), // 1 minute old — still dispatching
    });
    const r = await runWiseStrandRecoverySweeps({ now: NOW });
    expect(r.missedDispatch.alertedCycles).toEqual([]);
    expect(alertsCode("WISE_BATCH_STRAND_DETECTED")).toHaveLength(0);
  });

  it("never issues a money-moving write (no SENT/CONFIRMED update) from a strand sweep", async () => {
    seedCycle("cyc-1");
    seedPayment({ id: "p1", payCycleId: "cyc-1", status: "PENDING", providerPayoutId: null, createdAt: ago(3 * HOUR) });
    seedPayment({ id: "p2", status: "SENT", providerPayoutId: null, createdAt: ago(3 * HOUR) });
    await runWiseStrandRecoverySweeps({ now: NOW });
    const moneyWrites = H.prisma.payment.updateMany.mock.calls.filter((c) => {
      const d = (c[0] as { data: { status?: string } }).data;
      return d.status === "SENT" || d.status === "CONFIRMED";
    });
    expect(moneyWrites).toHaveLength(0);
  });

  it("strand sweeps advance an oldest-first cursor and wrap (bounded budget)", async () => {
    seedCycle("cyc-1");
    for (let i = 1; i <= 3; i++) {
      seedPayment({
        id: `s${i}`,
        payCycleId: "cyc-1",
        status: "PENDING",
        providerPayoutId: null,
        createdAt: ago((4 - i) * HOUR),
      });
    }
    const r1 = await runWiseStrandRecoverySweeps({ budget: 2, now: NOW });
    expect(r1.missedDispatch.visited).toEqual(["s1", "s2"]);
    expect(H.store.cursors.get("strand-recovery:missed-dispatch")?.cursor).toContain("s2");
    const r2 = await runWiseStrandRecoverySweeps({ budget: 2, now: NOW });
    expect(r2.missedDispatch.visited).toEqual(["s3"]);
    expect(r2.missedDispatch.wrapped).toBe(true);
  });
});
