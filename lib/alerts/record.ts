/**
 * `recordAlert` — the single entry point every catch block uses to file a
 * SystemAlert row.
 *
 * Contract (codex-review-hardened):
 *   - NEVER throws. The caller's catch block must be free to await this
 *     and then `throw err` to let BullMQ retry. If recording the alert
 *     fails, we swallow the failure and log to console as a last resort.
 *   - Bounded by RECORD_TIMEOUT_MS (1.5 s). A slow database must not block
 *     a publish path's failure handling.
 *   - Atomic upsert: same fingerprint → increment occurrenceCount and
 *     escalate severity to the max of (existing, incoming). Different
 *     fingerprint → new row.
 *   - Auto-reopen: if the row was previously resolved (resolvedAt set) and
 *     fires again, clear resolvedAt and increment reopenCount.
 *   - Context is redacted via `redactForAlert` BEFORE the upsert. The
 *     contextTruncated flag is persisted so the UI can warn the user.
 *
 * Fingerprint = sha256(source + ":" + code). NOT the message — the message
 * is the freshest occurrence's text, so it changes per invocation; the
 * code is stable per failure mode.
 */
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import {
  type AlertCode,
  type AlertSeverity,
  type AlertSource,
  SEVERITY_ORDER,
} from "./registry";
import { redactForAlert } from "./redact";

/** Hard cap on how long recordAlert is willing to wait on Prisma. */
const RECORD_TIMEOUT_MS = 1_500;
/** Ring-buffer size for recentOccurrences. */
const RECENT_OCCURRENCES_LIMIT = 5;

export interface RecordAlertInput {
  severity: AlertSeverity;
  source: AlertSource;
  code: AlertCode;
  message: string;
  /** Optional Error — its message + stack will land in context after redaction. */
  error?: unknown;
  /** Free-form context (will be redacted + capped). */
  context?: Record<string, unknown>;
  /** Pointer for entity-scoped filtering (post id, campaign id, etc.). */
  entityType?: string;
  entityId?: string;
}

/**
 * Compute the dedup fingerprint for a (source, code) tuple. Exported so
 * tests can verify the same input produces the same fingerprint.
 */
export function computeFingerprint(source: string, code: string): string {
  return createHash("sha256").update(`${source}:${code}`).digest("hex");
}

interface RingBufferEntry {
  at: string;
  excerpt: string;
}

/**
 * Build the new `recentOccurrences` ring buffer.
 * - Take the existing buffer (if any), prepend the new entry, truncate to
 *   RECENT_OCCURRENCES_LIMIT.
 */
function nextRingBuffer(
  existing: unknown,
  newEntry: RingBufferEntry,
): RingBufferEntry[] {
  const list: RingBufferEntry[] = Array.isArray(existing)
    ? (existing as RingBufferEntry[]).filter(
        (e): e is RingBufferEntry =>
          typeof e === "object" && e !== null && typeof e.at === "string" && typeof e.excerpt === "string",
      )
    : [];
  return [newEntry, ...list].slice(0, RECENT_OCCURRENCES_LIMIT);
}

/**
 * Run `op` with a timeout. If `op` exceeds `ms` ms, the Promise.race rejects
 * with a Timeout error — the OUTER try/catch in recordAlert swallows it.
 */
function withTimeout<T>(op: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    op,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`recordAlert timeout after ${ms}ms`)), ms),
    ),
  ]);
}

/**
 * File a SystemAlert row. See module-level doc for the full contract.
 *
 * Returns void — recording is fire-and-forget from the caller's perspective.
 * The caller is expected to immediately re-throw the original error so the
 * BullMQ worker / Next.js route still surfaces the failure to the runtime.
 */
export async function recordAlert(input: RecordAlertInput): Promise<void> {
  try {
    const fingerprint = computeFingerprint(input.source, input.code);

    // Build the redacted context. Always include the redacted error in there
    // when one was supplied — the message + stack is the most useful trace.
    const contextSeed: Record<string, unknown> = { ...(input.context ?? {}) };
    if (input.error !== undefined) {
      contextSeed.__error__ = input.error;
    }
    const redacted = redactForAlert(contextSeed);

    // Clip the message itself the same way the redactor clips strings, so a
    // 1 MB stringified error message can't blow up the row.
    const message = clipMessage(input.message);

    // Ring-buffer entry for this occurrence.
    const newRingEntry: RingBufferEntry = {
      at: new Date().toISOString(),
      excerpt: message.slice(0, 200),
    };

    // Look up existing first so we can decide:
    //   - severity = max(existing.severity, incoming.severity)
    //   - resolvedAt: clear if existing was resolved (auto-reopen)
    //   - reopenCount: increment if existing was resolved
    //   - recentOccurrences: prepend + slice
    //
    // Two callers hitting the same fingerprint at once will race. The
    // unique index on `fingerprint` + Prisma's upsert serialize correctly
    // — at worst, one of them increments occurrenceCount past where the
    // other read; the count is best-effort.
    const existing = await withTimeout(
      prisma.systemAlert.findUnique({
        where: { fingerprint },
        select: {
          severity: true,
          resolvedAt: true,
          recentOccurrences: true,
        },
      }),
      RECORD_TIMEOUT_MS,
    );

    const incomingRank = SEVERITY_ORDER[input.severity];
    const existingRank = existing
      ? SEVERITY_ORDER[(existing.severity ?? "INFO") as AlertSeverity]
      : -1;
    const escalatedSeverity =
      existingRank > incomingRank ? existing!.severity : input.severity;

    const reopening = existing?.resolvedAt != null;

    const ring = nextRingBuffer(existing?.recentOccurrences ?? null, newRingEntry);

    await withTimeout(
      prisma.systemAlert.upsert({
        where: { fingerprint },
        create: {
          severity: input.severity,
          source: input.source,
          code: input.code,
          message,
          context: redacted.value as Prisma.InputJsonValue,
          contextTruncated: redacted.truncated,
          fingerprint,
          recentOccurrences: ring as unknown as Prisma.InputJsonValue,
          entityType: input.entityType ?? null,
          entityId: input.entityId ?? null,
        },
        update: {
          // occurrenceCount += 1; same SQL — Prisma compiles `increment` to
          // a single atomic UPDATE.
          occurrenceCount: { increment: 1 },
          severity: escalatedSeverity,
          message,
          context: redacted.value as Prisma.InputJsonValue,
          contextTruncated: redacted.truncated,
          lastSeenAt: new Date(),
          recentOccurrences: ring as unknown as Prisma.InputJsonValue,
          ...(reopening
            ? {
                resolvedAt: null,
                resolvedBy: null,
                reopenCount: { increment: 1 },
              }
            : {}),
          // Update entity refs ONLY when the caller supplied one — never
          // overwrite an existing pointer with null.
          ...(input.entityType !== undefined
            ? { entityType: input.entityType }
            : {}),
          ...(input.entityId !== undefined ? { entityId: input.entityId } : {}),
        },
      }),
      RECORD_TIMEOUT_MS,
    );
  } catch (err) {
    // Last-ditch console log so a recordAlert failure can still be triaged
    // from worker stdout. NEVER re-throw — that would defeat the contract.
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(
      `[alerts] recordAlert dropped (${input.source}:${input.code}): ${errMsg}`,
    );
  }
}

/** Match the redactor's MAX_STRING_LEN so messages don't bypass the cap. */
function clipMessage(s: string): string {
  const MAX = 2_048;
  if (s.length <= MAX) return s;
  return s.slice(0, MAX) + `…[${s.length - MAX} chars clipped]`;
}
