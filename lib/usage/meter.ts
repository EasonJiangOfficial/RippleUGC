/**
 * lib/usage/meter.ts — the single atomic writer for UsageMonthly rows (the
 * per-user cost dashboard's metering table).
 *
 * NODE-ONLY, PRISMA-ONLY: this module is imported by BOTH the Next.js app and
 * the Railway worker (worker/*.ts) — it must never import `next/*`, any
 * route/session helper, or any UI code. Keep the import list to `@prisma/client`
 * + sibling lib/usage files only.
 *
 * Contract (design doc 2026-07-17):
 *   - `meterUsage` is a single atomic upsert-increment on the row's unique key
 *     (attributionKey, month, provider, operation, model, unit) — concurrent
 *     callers for the SAME key both land (Postgres serializes the upsert), never
 *     overwrite each other.
 *   - AWAITED, FAIL-OPEN: the caller `await`s this call, but it NEVER throws.
 *     A DB error (or bad input) is caught, logged, and recorded on the
 *     in-process health counter — the provider call this instruments must
 *     never be broken by a metering failure.
 *   - Callers MUST capture `occurredAt` BEFORE the provider call so a request
 *     that straddles a month boundary books to the month the WORK started in,
 *     not the month the write happened to land in.
 *   - This is launch-forward, best-effort metering — NOT a durable outbox. A
 *     write that fails is lost (counted only in the health counter), by
 *     design; a durable retry queue that could block provider work is
 *     explicitly out of scope for v1.
 */
import { prisma } from "@/lib/prisma";

export interface MeterUsageInput {
  /** "user:<id>" or "system:<reason>" — see lib/usage/attribution.ts. */
  attributionKey: string;
  /** Denormalized User.id for "user:*" attribution; null/undefined otherwise. */
  userId?: string | null;
  /** Captured BEFORE the provider call. Truncated to first-of-month UTC. */
  occurredAt: Date;
  /** openai | groq | apify | email */
  provider: string;
  /** chat | embedding | asr | actor-run | send */
  operation: string;
  /** Provider model id, e.g. "gpt-4o-mini". Empty string when not applicable. */
  model?: string;
  /** call | input_token | output_token | audio_second | run | send */
  unit: string;
  /** Non-negative integer amount to add to the running total. */
  quantity: number | bigint;
  /** True when `quantity` is an approximation, not a provider-reported exact figure. */
  estimatedQty?: boolean;
}

export type MeterUsageResult =
  | { ok: true }
  | { ok: false; error: string };

// ─── In-process health counter ─────────────────────────────────────────────
// Deliberately module-level, in-memory state (not Redis/DB) — a metering
// failure must be observable without depending on ANOTHER piece of
// infrastructure that could also be down. Reset only by tests.

interface MeterHealthState {
  failureCount: number;
  lastError: string | null;
  lastFailureAt: Date | null;
}

let health: MeterHealthState = {
  failureCount: 0,
  lastError: null,
  lastFailureAt: null,
};

/** Read-only snapshot of the metering health counter. */
export function getMeterHealth(): Readonly<MeterHealthState> {
  return { ...health };
}

/** Test-only: reset the health counter to its initial state. */
export function resetMeterHealth(): void {
  health = { failureCount: 0, lastError: null, lastFailureAt: null };
}

function recordFailure(error: unknown): void {
  health = {
    failureCount: health.failureCount + 1,
    lastError: error instanceof Error ? error.message : String(error),
    lastFailureAt: new Date(),
  };
  console.error("[usage-meter] meterUsage failed (fail-open, no throw):", error);
}

/** Truncate a Date to first-of-month UTC (the UsageMonthly.month grain). */
export function monthStartUtc(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

function validate(input: MeterUsageInput): string | null {
  if (!input.attributionKey) return "attributionKey is required";
  if (!input.provider) return "provider is required";
  if (!input.operation) return "operation is required";
  if (!input.unit) return "unit is required";
  if (!(input.occurredAt instanceof Date) || Number.isNaN(input.occurredAt.getTime())) {
    return "occurredAt must be a valid Date";
  }
  if (typeof input.quantity === "number") {
    if (!Number.isFinite(input.quantity) || !Number.isInteger(input.quantity)) {
      return "quantity must be a finite integer";
    }
    if (input.quantity < 0) return "quantity must be non-negative";
  } else if (typeof input.quantity === "bigint") {
    // Compare against 0n directly. The previous `quantity < qtyNum` compared a
    // bigint against ITSELF (qtyNum was set to the same value in the bigint
    // branch) — always false — so a negative bigint like -1n slipped through
    // and booked `increment: -1n`, corrupting the running total.
    if (input.quantity < BigInt(0)) return "quantity must be non-negative";
  } else {
    return "quantity must be a number or bigint";
  }
  return null;
}

/**
 * Record `quantity` more units of usage against the (attributionKey, month,
 * provider, operation, model, unit) row, creating it at 0 first if it doesn't
 * exist yet. Always resolves — see the fail-open contract above.
 */
export async function meterUsage(input: MeterUsageInput): Promise<MeterUsageResult> {
  const invalidReason = validate(input);
  if (invalidReason) {
    recordFailure(new Error(`invalid meterUsage input: ${invalidReason}`));
    return { ok: false, error: invalidReason };
  }

  const month = monthStartUtc(input.occurredAt);
  const model = input.model ?? "";
  const quantity = BigInt(input.quantity);
  const estimatedQty = input.estimatedQty ?? false;
  const userId = input.userId ?? null;

  try {
    await prisma.usageMonthly.upsert({
      where: {
        attributionKey_month_provider_operation_model_unit: {
          attributionKey: input.attributionKey,
          month,
          provider: input.provider,
          operation: input.operation,
          model,
          unit: input.unit,
        },
      },
      create: {
        attributionKey: input.attributionKey,
        userId,
        month,
        provider: input.provider,
        operation: input.operation,
        model,
        unit: input.unit,
        quantity,
        estimatedQty,
      },
      update: {
        quantity: { increment: quantity },
        // A later call for the same key that reports a real (non-estimated)
        // figure should be able to clear a previously-estimated flag, but a
        // later ESTIMATED call must never clear a prior exact flag back to
        // "looks exact" — estimatedQty can only go true -> stay true once set
        // by any contributing call this aggregation period. We OR the flags:
        // once any contributor was an estimate, the accumulated total is an
        // estimate.
        ...(estimatedQty ? { estimatedQty: true } : {}),
      },
    });
    return { ok: true };
  } catch (err) {
    recordFailure(err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
