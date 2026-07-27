/**
 * Phase F — cursor-based, oldest-first Wise reconciliation (spec §3.4, §5; gap G10).
 *
 * The pre-launch reconcile observers used fixed `take:200/100` queries with no
 * ordering: at scale the same newest rows were re-scanned forever while older rows
 * STARVED, and a SENT row whose status poll returned null was silently skipped with
 * NO alert (G10). This module replaces them with **keyset cursor** sweeps that:
 *
 *   - visit rows OLDEST-first by `(createdAt, id)`, persisting progress per sweep in
 *     `WiseReconciliationCursor`, bounded by a per-sweep `budget`, and WRAPPING to the
 *     start when the tail is reached — so every row is eventually visited, no starvation.
 *   - poll each row's Wise transfer status IN THE ROW'S OWN environment and classify
 *     terminal states with the SAME source of truth the webhook + batch use
 *     (`mapWiseStateToPaymentStatus`): COMPLETED→CONFIRMED, definitive reject→FAILED,
 *     anything ambiguous stays SENT — never guessed.
 *   - when a poll returns null / a malformed id / an env-mismatch past a durable
 *     consecutive-visit THRESHOLD, emit exactly one deduped, cause-classified alert —
 *     a stranded row is never silent.
 *   - alert (never mutate) on a row still in a KNOWN non-terminal state more than 6h
 *     after send — the created-but-UNFUNDED case, which emits no webhook and polls
 *     back non-terminal forever, so MANUAL reconciliation is the only resolution.
 *   - release the durable per-brand COMMITTED `WiseSpendReservation` hold once (and ONLY
 *     once) every covered row of a cycle/payment is terminal — fail-closed on partial
 *     coverage.
 *   - roll a fully-terminal cycle CLOSED→PAID via an idempotent guarded CAS.
 *
 * App-importable-safe: imports ONLY prisma, the Wise status poll + the shared state
 * classifier, the alert recorder, and the reservation-release primitive. It imports
 * NOTHING from `worker/**` (the worker's reconcile ticks call the two entry points here).
 *
 * TDD / determinism: every external effect is a mocked seam; `now` is injected; there
 * are no wall-clock sleeps.
 */
import { prisma } from "@/lib/prisma";
import { getWiseTransferStatus } from "@/lib/payout/wise-payouts";
import { releaseReservation } from "@/lib/payout/wise-spend-reservation";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
// The SINGLE source of truth for Wise-state → Payment-status classification, shared
// with the webhook so the reconciler can never drift. Importing these PURE functions
// does not modify wise-webhook.ts.
import {
  mapWiseStateToPaymentStatus,
  isWiseReversalState,
} from "@/lib/payout/wise-webhook";

/** Payment.provider value for a Wise-routed row (mirrors WISE_PAYMENT_PROVIDER). */
const WISE_PROVIDER = "WISE";

/** Non-terminal Payment statuses — a row here can still change. */
const NON_TERMINAL_STATUSES = ["PENDING", "APPROVED", "SENT"] as const;
/** Active reservation states that HOLD balance. */
const ACTIVE_RESERVATION_STATES = ["PENDING", "COMMITTED"] as const;

/** Durable per-sweep cursor keys (WiseReconciliationCursor.sweepName). */
const SWEEP = {
  SENT_CONFIRM: "track-payouts:sent-confirm",
  REVERSAL_BACKSTOP: "track-payouts:reversal-backstop",
  STRAND_MISSED_DISPATCH: "strand-recovery:missed-dispatch",
  STRAND_SENT_NULL_ID: "strand-recovery:sent-null-id",
} as const;

/** Default rows visited per sweep (bounded budget — no unbounded scans). */
const DEFAULT_BUDGET = 200;
/** Consecutive sweep visits a poll must fail before a poll-failure alert fires. */
const POLL_MISS_THRESHOLD = 3;
/**
 * How long a SENT row may sit in a KNOWN non-terminal Wise state before the sweep
 * alerts an operator (the "6h stuck alert" the batch + manual lanes' comments cite).
 *
 * This is the ONLY signal for a created-but-UNFUNDED transfer. Both Wise lanes
 * deliberately leave such a row SENT (the emergency stop flipped OFF between create
 * and fund, or an AMBIGUOUS fund outcome) because guessing FAILED could double-send.
 * Wise reports an unfunded transfer as `incoming_payment_waiting`, which
 * `mapWiseStateToPaymentStatus` maps back to non-terminal SENT — so the confirm sweep
 * no-ops on it forever, no webhook is ever emitted, and without this alert the row
 * sits unpaid with NO operator signal until Wise expires it days later. Alert-only:
 * the money state must never be guessed (no auto-fund, no auto-cancel).
 */
const STUCK_NONTERMINAL_MS = 6 * 60 * 60 * 1000;
/**
 * Grace before a still-undispatched / id-less row is flagged a strand, so the strand
 * sweep never races the close→dispatch outbox on a freshly-closed cycle (spec 3.2).
 */
const STRAND_GRACE_MS = 15 * 60_000;

type SweepName = (typeof SWEEP)[keyof typeof SWEEP];
type PollCause = "null" | "malformed-id" | "env-mismatch";

export interface SweepOptions {
  /** Max rows visited by EACH sub-sweep this tick. Default {@link DEFAULT_BUDGET}. */
  budget?: number;
  /** Injected clock (timestamps + grace). Default `new Date()`. */
  now?: Date;
}

export interface CursorSweepOutcome {
  /** Ids visited this tick, oldest-first. */
  visited: string[];
  /** The persisted keyset cursor after this tick (null = wrapped to start). */
  cursor: string | null;
  /** True when this tick reached the tail and reset the cursor to the start. */
  wrapped: boolean;
}

export interface TrackSweepResult {
  sentConfirm: CursorSweepOutcome & {
    confirmed: string[];
    failed: string[];
    /**
     * Rows still in a KNOWN non-terminal Wise state past {@link STUCK_NONTERMINAL_MS}
     * — the created-but-unfunded case. Alerted for MANUAL reconciliation, never mutated.
     */
    stuckAlerted: string[];
  };
  reversalBackstop: CursorSweepOutcome & { reversedAlerted: string[] };
}

export interface StrandSweepResult {
  missedDispatch: CursorSweepOutcome & { alertedCycles: string[] };
  sentNullId: CursorSweepOutcome & { alertedPayments: string[] };
}

// ─── keyset cursor helpers ───────────────────────────────────────────────────

interface KeysetPos {
  createdAt: Date;
  id: string;
}

function encodeCursor(row: { createdAt: Date; id: string }): string {
  return `${row.createdAt.toISOString()}|${row.id}`;
}

function decodeCursor(raw: string | null | undefined): KeysetPos | null {
  if (!raw) return null;
  const sep = raw.indexOf("|");
  if (sep < 0) return null;
  const createdAt = new Date(raw.slice(0, sep));
  const id = raw.slice(sep + 1);
  if (Number.isNaN(createdAt.getTime()) || !id) return null;
  return { createdAt, id };
}

/** Prisma AND-clause that selects rows STRICTLY after the keyset position. */
function keysetAfter(pos: KeysetPos | null): Record<string, unknown> {
  if (!pos) return {};
  return {
    OR: [
      { createdAt: { gt: pos.createdAt } },
      { createdAt: pos.createdAt, id: { gt: pos.id } },
    ],
  };
}

async function readCursor(sweepName: SweepName): Promise<KeysetPos | null> {
  const row = await prisma.wiseReconciliationCursor.findUnique({
    where: { sweepName },
  });
  return decodeCursor(row?.cursor ?? null);
}

async function writeCursor(sweepName: SweepName, value: string | null): Promise<void> {
  await prisma.wiseReconciliationCursor.upsert({
    where: { sweepName },
    create: { sweepName, cursor: value },
    update: { cursor: value },
  });
}

/**
 * Run one bounded, oldest-first keyset page of `baseWhere` rows. Persists the cursor
 * to the last visited row, or WRAPS (clears the cursor) when the tail is reached —
 * guaranteeing every row is eventually visited (G10). `visit` is invoked per row in
 * order; it must never throw (each sweep isolates its own per-row work).
 */
async function runCursorPage<T extends { id: string; createdAt: Date }>(
  sweepName: SweepName,
  baseWhere: Record<string, unknown>,
  budget: number,
  fetchPage: (where: Record<string, unknown>, take: number) => Promise<T[]>,
  visit: (row: T) => Promise<void>,
): Promise<CursorSweepOutcome> {
  const pos = await readCursor(sweepName);
  const where = { ...baseWhere, ...keysetAfter(pos) };
  const rows = await fetchPage(where, budget);

  for (const row of rows) {
    await visit(row);
  }

  const visited = rows.map((r) => r.id);

  // Fewer than a full page (or nothing past the cursor) means the tail was reached:
  // WRAP so the next tick starts over from the oldest row. A full page leaves the
  // cursor at the last visited row so the next tick resumes strictly after it.
  if (rows.length < budget) {
    await writeCursor(sweepName, null);
    return { visited, cursor: null, wrapped: true };
  }
  const cursor = encodeCursor(rows[rows.length - 1]);
  await writeCursor(sweepName, cursor);
  return { visited, cursor, wrapped: false };
}

// ─── durable poll-miss counter (WiseReconciliationCursor as a KV store) ───────
// A JSON-column-free durable scheme (spec 3.4): one WiseReconciliationCursor row per
// (payment, cause), sweepName = `pollmiss:<paymentId>:<cause>`, cursor = the decimal
// consecutive-miss count. Namespacing the paymentId as the key PREFIX lets a
// successful poll clear every counter for a payment with one prefix deleteMany.

function pollMissKey(paymentId: string, cause: PollCause): string {
  return `pollmiss:${paymentId}:${cause}`;
}

/** Increment the durable consecutive-miss counter; returns the new count. */
async function bumpPollMiss(paymentId: string, cause: PollCause): Promise<number> {
  const key = pollMissKey(paymentId, cause);
  const existing = await prisma.wiseReconciliationCursor.findUnique({
    where: { sweepName: key },
  });
  const next = (Number.parseInt(existing?.cursor ?? "0", 10) || 0) + 1;
  await prisma.wiseReconciliationCursor.upsert({
    where: { sweepName: key },
    create: { sweepName: key, cursor: String(next) },
    update: { cursor: String(next) },
  });
  return next;
}

/** Clear ALL poll-miss counters for a payment (a poll succeeded / row resolved). */
async function clearPollMiss(paymentId: string): Promise<void> {
  await prisma.wiseReconciliationCursor.deleteMany({
    where: { sweepName: { startsWith: `pollmiss:${paymentId}:` } },
  });
}

/**
 * Emit exactly one deduped poll-failure alert per (payment, cause) episode, at the
 * moment the durable consecutive-miss counter first crosses the threshold. recordAlert
 * additionally dedups by fingerprint, so this is idempotent even if re-crossed.
 */
async function handlePollMiss(
  paymentId: string,
  cause: PollCause,
  rawId: string | null,
): Promise<void> {
  const count = await bumpPollMiss(paymentId, cause);
  if (count === POLL_MISS_THRESHOLD) {
    await recordAlert(pollFailureAlert(cause, paymentId, rawId));
  }
}

/** The registry code + entity + severity for each poll-failure cause. */
function pollFailureAlert(cause: PollCause, paymentId: string, transferId: string | null) {
  const base = {
    source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
    entityId: paymentId,
  };
  switch (cause) {
    case "null":
      return {
        ...base,
        severity: "WARN" as const,
        code: ALERT_CODES.WISE_BATCH_SENT_STUCK_NONTERMINAL,
        entityType: "wise-poll-null",
        message: `Wise status poll for SENT payment ${paymentId} (transfer ${transferId}) returned null/malformed for ${POLL_MISS_THRESHOLD} consecutive reconcile sweeps — cannot confirm terminal state; needs manual reconciliation.`,
      };
    case "malformed-id":
      return {
        ...base,
        severity: "ERROR" as const,
        code: ALERT_CODES.WISE_BATCH_SENT_NO_TRANSFER_ID,
        entityType: "wise-poll-malformed-id",
        message: `SENT Wise payment ${paymentId} carries an unusable transfer id ("${transferId}") — it cannot be polled and is stranded; needs manual reconciliation.`,
      };
    case "env-mismatch":
      return {
        ...base,
        severity: "ERROR" as const,
        code: ALERT_CODES.WISE_BATCH_SENT_STUCK_NONTERMINAL,
        entityType: "wise-poll-env-mismatch",
        message: `SENT Wise payment ${paymentId} (transfer ${transferId}) was sent in a DIFFERENT Wise environment than the brand is currently connected to — it cannot be safely polled in the wrong environment; needs manual reconciliation.`,
      };
  }
}

// ─── per-brand effective environment (spec 3.5 / S4) ─────────────────────────

type WiseEnv = "SANDBOX" | "LIVE";

/**
 * The Wise environment the brand's current integration would poll against — LIVE only
 * when the integration is live AND the app is live (PAYMENT_MODE=live), else SANDBOX.
 * Mirrors `getWiseBase` (lib/payout/wise-payouts.ts:30). Returns null when the brand has
 * no Wise integration row (env cannot be determined). Cached per sweep tick per brand.
 */
async function resolveBrandEnv(
  brandId: string,
  cache: Map<string, WiseEnv | null>,
): Promise<WiseEnv | null> {
  if (cache.has(brandId)) return cache.get(brandId) ?? null;
  const integration = await prisma.paymentIntegration.findFirst({
    where: { brandId, provider: WISE_PROVIDER },
    select: { wiseLive: true },
  });
  const env: WiseEnv | null =
    integration == null
      ? null
      : integration.wiseLive && process.env.PAYMENT_MODE === "live"
        ? "LIVE"
        : "SANDBOX";
  cache.set(brandId, env);
  return env;
}

// ─── reservation release + PAID rollup (fail-closed) ─────────────────────────

/**
 * Release the cycle's COMMITTED spend hold ONLY when every COVERED row (the frozen
 * `wiseEligibleAtClose` set) is terminal. Partial coverage KEEPS the hold (fail closed)
 * so a concurrent process can never re-spend the same balance mid-settlement.
 */
async function releaseCycleReservationIfCovered(payCycleId: string): Promise<void> {
  const nonTerminalCovered = await prisma.payment.count({
    where: {
      payCycleId,
      wiseEligibleAtClose: true,
      status: { in: [...NON_TERMINAL_STATUSES] },
    },
  });
  if (nonTerminalCovered > 0) return; // fail-closed: keep the hold

  const holds = await prisma.wiseSpendReservation.findMany({
    where: { payCycleId, state: { in: [...ACTIVE_RESERVATION_STATES] } },
    select: { id: true },
  });
  for (const h of holds) {
    await releaseReservation(h.id);
  }
}

/** Release a manual Pay-Now paymentId-keyed hold now that its single payment is terminal. */
async function releasePaymentReservation(paymentId: string): Promise<void> {
  const holds = await prisma.wiseSpendReservation.findMany({
    where: { paymentId, state: { in: [...ACTIVE_RESERVATION_STATES] } },
    select: { id: true },
  });
  for (const h of holds) {
    await releaseReservation(h.id);
  }
}

/**
 * Roll a cycle CLOSED→PAID when NO payable row remains non-terminal. Idempotent guarded
 * CAS: the `status:CLOSED` predicate makes it exactly-once — once PAID, a re-run matches
 * nothing. Fail-closed: any non-terminal payable row leaves the cycle CLOSED.
 */
async function rollupCyclePaidIfComplete(payCycleId: string, now: Date): Promise<void> {
  const nonTerminal = await prisma.payment.count({
    where: { payCycleId, status: { in: [...NON_TERMINAL_STATUSES] } },
  });
  if (nonTerminal > 0) return; // a payable row is still in flight — not PAID
  await prisma.payCycle.updateMany({
    where: { id: payCycleId, status: "CLOSED" },
    data: { status: "PAID", paidAt: now },
  });
}

/** After a row reaches terminal, settle its holds + attempt the cycle PAID rollup. */
async function settleAfterTerminal(
  row: { id: string; payCycleId: string | null },
  now: Date,
): Promise<void> {
  await releasePaymentReservation(row.id);
  if (row.payCycleId) {
    await releaseCycleReservationIfCovered(row.payCycleId);
    await rollupCyclePaidIfComplete(row.payCycleId, now);
  }
}

// ─── entry point: track-payouts (kind "track-payouts") ───────────────────────

interface SentRow {
  id: string;
  brandId: string | null;
  payCycleId: string | null;
  providerPayoutId: string | null;
  providerEnvironment: string | null;
  /** When the row was claimed SENT; the age basis for the stuck alert. */
  sentAt: Date | null;
  createdAt: Date;
}

/**
 * Job kind "track-payouts": (a) confirm SENT rows oldest-first, (b) emit deduped
 * cause-classified poll-failure alerts past the threshold, (c) re-check CONFIRMED rows
 * for a missed post-confirm reversal. Each sub-sweep is cursor-keyed + budget-bounded.
 */
export async function runWiseTrackPayoutsSweeps(
  opts: SweepOptions = {},
): Promise<TrackSweepResult> {
  const budget = opts.budget ?? DEFAULT_BUDGET;
  const now = opts.now ?? new Date();
  const envCache = new Map<string, WiseEnv | null>();

  const confirmed: string[] = [];
  const failed: string[] = [];
  /** Rows alerted as stuck non-terminal past {@link STUCK_NONTERMINAL_MS}. */
  const stuckAlerted: string[] = [];

  const paymentSelect = {
    id: true,
    brandId: true,
    payCycleId: true,
    providerPayoutId: true,
    providerEnvironment: true,
    sentAt: true,
    createdAt: true,
  } as const;

  // (a)+(b) SENT confirm sweep.
  const sentConfirm = await runCursorPage<SentRow>(
    SWEEP.SENT_CONFIRM,
    { provider: WISE_PROVIDER, status: "SENT", providerPayoutId: { not: null } },
    budget,
    (where, take) =>
      prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take,
        select: paymentSelect,
      }) as Promise<SentRow[]>,
    async (row) => {
      const rawId = row.providerPayoutId;
      const transferId = rawId != null ? Number(rawId) : NaN;

      // malformed-id: an id is present but not a usable positive integer → cannot poll.
      if (!Number.isInteger(transferId) || transferId <= 0) {
        await handlePollMiss(row.id, "malformed-id", rawId);
        return;
      }

      // env-mismatch: the row's env differs from the brand's current effective env →
      // never poll a row against the wrong Wise environment (spec S4).
      const brandEnv = row.brandId ? await resolveBrandEnv(row.brandId, envCache) : null;
      if (row.providerEnvironment && brandEnv && row.providerEnvironment !== brandEnv) {
        await handlePollMiss(row.id, "env-mismatch", rawId);
        return;
      }

      const polled = row.brandId
        ? await getWiseTransferStatus(row.brandId, transferId)
        : null;
      if (!polled || typeof polled.status !== "string") {
        await handlePollMiss(row.id, "null", rawId);
        return;
      }

      const mapped = mapWiseStateToPaymentStatus(polled.status);
      if (mapped === "CONFIRMED" || mapped === "FAILED") {
        const res = await prisma.payment.updateMany({
          // Terminal-transition guard (mirrors the webhook): only a not-yet-terminal
          // row may be flipped, so a re-run / concurrent webhook is idempotent.
          where: { id: row.id, status: { notIn: ["CONFIRMED", "FAILED"] } },
          data:
            mapped === "CONFIRMED"
              ? { status: "CONFIRMED", confirmedAt: now }
              : {
                  status: "FAILED",
                  failureReason: `Reconciliation: Wise transfer ${transferId} reached terminal state "${polled.status}"`,
                },
        });
        await clearPollMiss(row.id);
        if (res.count > 0) {
          (mapped === "CONFIRMED" ? confirmed : failed).push(row.id);
          await settleAfterTerminal(row, now);
        }
        return;
      }

      // mapped === "SENT" (known non-terminal like processing) or null (unknown state).
      // A KNOWN non-terminal state is a valid answer → reset the miss counter. An
      // UNKNOWN/unmapped state is a malformed poll → count it toward the threshold.
      if (mapped === "SENT") {
        await clearPollMiss(row.id);
        // The created-but-UNFUNDED case: a valid, KNOWN non-terminal answer that will
        // never advance on its own. Past the threshold this is the only operator signal
        // that exists for it — alert-only, never a status guess. recordAlert dedups per
        // (code, entityType, entityId), so the hourly ticks collapse to one incident.
        const sentAge = now.getTime() - (row.sentAt ?? row.createdAt).getTime();
        if (sentAge > STUCK_NONTERMINAL_MS) {
          await recordAlert({
            severity: "ERROR",
            source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
            code: ALERT_CODES.WISE_BATCH_SENT_STUCK_NONTERMINAL,
            entityType: "wise-payment-stuck",
            entityId: row.id,
            message: `SENT Wise payment ${row.id} (transfer ${transferId}) is STILL in non-terminal Wise state "${polled.status}" more than 6h after send. A transfer created but never FUNDED reports exactly this forever and emits no webhook, so no automatic backstop can resolve it. MANUAL RECONCILIATION REQUIRED: fund/re-drive or cancel transfer ${transferId} in Wise. Alert-only — the row is left SENT (never guessed) and reads PROCESSING to the brand with its amount still owed.`,
            context: { transferId, state: polled.status },
          });
          stuckAlerted.push(row.id);
        }
      } else {
        await handlePollMiss(row.id, "null", rawId);
      }
    },
  );

  // (c) Reversal backstop: re-check CONFIRMED rows for a missed post-confirm reversal.
  const reversedAlerted: string[] = [];
  const reversalBackstop = await runCursorPage<SentRow>(
    SWEEP.REVERSAL_BACKSTOP,
    { provider: WISE_PROVIDER, status: "CONFIRMED", providerPayoutId: { not: null } },
    budget,
    (where, take) =>
      prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take,
        select: paymentSelect,
      }) as Promise<SentRow[]>,
    async (row) => {
      const rawId = row.providerPayoutId;
      const transferId = rawId != null ? Number(rawId) : NaN;
      if (!Number.isInteger(transferId) || transferId <= 0) return;
      // Only poll a CONFIRMED row in its own env (skip on mismatch — best-effort backstop).
      const brandEnv = row.brandId ? await resolveBrandEnv(row.brandId, envCache) : null;
      if (row.providerEnvironment && brandEnv && row.providerEnvironment !== brandEnv) return;

      const polled = row.brandId
        ? await getWiseTransferStatus(row.brandId, transferId)
        : null;
      if (!polled || typeof polled.status !== "string") return;

      if (isWiseReversalState(polled.status)) {
        // Post-confirm reversal accounting is an OWNER decision — alert only, NO status
        // mutation. recordAlert dedups per (payment) fingerprint so re-checks collapse.
        await recordAlert({
          severity: "ERROR",
          source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
          code: ALERT_CODES.WISE_PAYOUT_REVERSED_POST_CONFIRM,
          entityType: "wise-payment",
          entityId: row.id,
          message: `Wise reversal state "${polled.status}" observed for ALREADY-CONFIRMED payment ${row.id} (transfer ${transferId}) — money shown as paid was returned/charged back. Left CONFIRMED (reversal accounting is an owner decision); manual remediation required.`,
          context: { transferId, state: polled.status },
        });
        reversedAlerted.push(row.id);
      }
    },
  );

  return {
    sentConfirm: { ...sentConfirm, confirmed, failed, stuckAlerted },
    reversalBackstop: { ...reversalBackstop, reversedAlerted },
  };
}

// ─── entry point: strand-recovery (kind "strand-recovery") ───────────────────

interface StrandRow {
  id: string;
  payCycleId: string | null;
  createdAt: Date;
}

/**
 * Job kind "strand-recovery": observation + alert ONLY (never auto-pays). Two cursor
 * sweeps, oldest-first, budget-bounded, aged past the dispatch grace:
 *   - missed-dispatch: PENDING/APPROVED rows (frozen-eligible) on a CLOSED WISE_BATCH
 *     cycle with no transfer id — a batch that never dispatched. Alerted per cycle.
 *   - sent-null-id: SENT rows whose transfer id was never persisted (a kill in the
 *     ~40s create→fund window) — invisible to every other backstop. Alerted per payment.
 *
 * Deterministic id-recovery via a customerTransactionId lookup is NOT performed:
 * wise-payouts exposes no transfer-lookup-by-customerTransactionId primitive (only the
 * deterministic id GENERATOR), so per spec ("where wise-payouts already supports it")
 * this stays alert-only until that primitive exists — see the reported concern.
 */
export async function runWiseStrandRecoverySweeps(
  opts: SweepOptions = {},
): Promise<StrandSweepResult> {
  const budget = opts.budget ?? DEFAULT_BUDGET;
  const now = opts.now ?? new Date();
  const ageCutoff = new Date(now.getTime() - STRAND_GRACE_MS);

  const strandSelect = { id: true, payCycleId: true, createdAt: true } as const;

  // missed-dispatch — PENDING/APPROVED frozen-eligible rows, no id, CLOSED WISE_BATCH.
  const alertedCycles: string[] = [];
  const seenCycles = new Set<string>();
  const missedDispatch = await runCursorPage<StrandRow>(
    SWEEP.STRAND_MISSED_DISPATCH,
    {
      provider: WISE_PROVIDER,
      status: { in: ["PENDING", "APPROVED"] },
      providerPayoutId: null,
      wiseEligibleAtClose: true,
      createdAt: { lt: ageCutoff },
      // Per-creator rails: a MIXED cycle's Wise lane strands exactly like a pure
      // WISE_BATCH cycle's (same provider=WISE + wiseEligibleAtClose row scope).
      payCycle: { status: "CLOSED", payoutRoute: { in: ["WISE_BATCH", "MIXED"] } },
    },
    budget,
    (where, take) =>
      prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take,
        select: strandSelect,
      }) as Promise<StrandRow[]>,
    async (row) => {
      if (!row.payCycleId || seenCycles.has(row.payCycleId)) return;
      seenCycles.add(row.payCycleId);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_BATCH_STRAND_DETECTED,
        entityType: "wise-cycle",
        entityId: row.payCycleId,
        message: `CLOSED WISE_BATCH cycle ${row.payCycleId} has frozen-eligible payments still PENDING/APPROVED with no Wise transfer id past the dispatch grace — the batch never dispatched. Observation only (never auto-paid); operator must re-run or reconcile.`,
      });
      alertedCycles.push(row.payCycleId);
    },
  );

  // sent-null-id — SENT rows whose transfer id was never persisted.
  const alertedPayments: string[] = [];
  const sentNullId = await runCursorPage<StrandRow>(
    SWEEP.STRAND_SENT_NULL_ID,
    {
      provider: WISE_PROVIDER,
      status: "SENT",
      providerPayoutId: null,
      createdAt: { lt: ageCutoff },
    },
    budget,
    (where, take) =>
      prisma.payment.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take,
        select: strandSelect,
      }) as Promise<StrandRow[]>,
    async (row) => {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.WISE_BATCH_PAYOUTS,
        code: ALERT_CODES.WISE_BATCH_SENT_NO_TRANSFER_ID,
        entityType: "wise-payment",
        entityId: row.id,
        message: `SENT Wise payment ${row.id} has NO persisted transfer id past the grace window — a kill in the create→fund window left an invisible strand. Observation only (never auto-paid); operator must reconcile in Wise.`,
      });
      alertedPayments.push(row.id);
    },
  );

  return {
    missedDispatch: { ...missedDispatch, alertedCycles },
    sentNullId: { ...sentNullId, alertedPayments },
  };
}
