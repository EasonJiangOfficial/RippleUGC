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
 *   - **Atomic** upsert via a single `INSERT ... ON CONFLICT (fingerprint)
 *     DO UPDATE` raw SQL statement. The previous two-step
 *     `findUnique → upsert` had a race window: two writers could both
 *     read a stale state and the later one would overwrite severity
 *     downward / double-increment reopenCount. The single-statement
 *     ON CONFLICT pushes severity escalation + reopen logic into SQL
 *     CASE expressions so both decisions are made against the CURRENT
 *     row state, not a stale read (codex CRITICAL findings #5 + #6).
 *   - Auto-reopen: if the row was previously resolved (resolvedAt set) and
 *     fires again, clear resolvedAt and increment reopenCount — also in
 *     the same atomic SQL.
 *   - Context is redacted via `redactForAlert` BEFORE the upsert. The
 *     contextTruncated flag is persisted so the UI can warn the user.
 *
 * Fingerprint = sha256(source + ":" + code). NOT the message — the message
 * is the freshest occurrence's text, so it changes per invocation; the
 * code is stable per failure mode.
 *
 * recentOccurrences buffer race: the buffer merge still reads the existing
 * row's buffer before writing, so under a perfect-race two parallel calls
 * may both prepend their entry to the SAME stale buffer; one of the writes
 * "wins" the field. That's acceptable — the buffer is informational; the
 * data-integrity fields (severity, occurrenceCount, reopenCount,
 * resolvedAt) are all decided in the atomic SQL.
 */
import { createHash, randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import {
  type AlertCode,
  type AlertSeverity,
  type AlertSource,
} from "./registry";
import { redactForAlert } from "./redact";
import { redactLogText } from "@/lib/log-redact";
import { shouldRecordAlert } from "./throttle";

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
 * Compute the dedup fingerprint for a (source, code [, entityType, entityId])
 * tuple. Exported so tests can verify the same input produces the same
 * fingerprint.
 *
 * Codex finding #3 — when entityType+entityId are both provided we fold them
 * into the hash so stale-heartbeat alerts for different services (or any
 * other entity-scoped alert) do NOT collapse into one SystemAlert row. When
 * either is null/undefined we fall back to the legacy `source:code` shape
 * to preserve fingerprint identity for the existing callers (publish-post,
 * stripe-webhook, etc.) and avoid orphaning their currently-open rows.
 */
export function computeFingerprint(
  source: string,
  code: string,
  entityType?: string | null,
  entityId?: string | null,
): string {
  const base = `${source}:${code}`;
  const key =
    entityType && entityId ? `${base}:${entityType}:${entityId}` : base;
  return createHash("sha256").update(key).digest("hex");
}

interface RingBufferEntry {
  at: string;
  excerpt: string;
}

/**
 * Build the new `recentOccurrences` ring buffer from the existing buffer
 * (if any) + the new entry. Caps at RECENT_OCCURRENCES_LIMIT.
 *
 * Exported so the test suite can drive it directly without a DB.
 */
export function nextRingBuffer(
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
    const fingerprint = computeFingerprint(
      input.source,
      input.code,
      input.entityType,
      input.entityId,
    );

    // Distributed throttle — see lib/alerts/throttle.ts. Storm protection:
    // a fingerprint that fires 100k/sec only writes once per WINDOW_SECONDS
    // GLOBALLY across all worker replicas, with the suppressed count rolled
    // into the next write's occurrenceCount via `pendingIncrement` (folded
    // into the SQL increment expression below). Fail-open on Redis outage.
    const throttle = await shouldRecordAlert(fingerprint);
    if (!throttle.proceed) {
      // Suppressed for this window; the pending counter accumulates in Redis
      // and rolls into the next allowed write.
      return;
    }
    const pendingIncrement = Math.max(0, throttle.pendingIncrement | 0);

    // Build the redacted context. Always include the redacted error in there
    // when one was supplied — the message + stack is the most useful trace.
    const contextSeed: Record<string, unknown> = { ...(input.context ?? {}) };
    if (input.error !== undefined) {
      contextSeed.__error__ = input.error;
    }
    const redacted = redactForAlert(contextSeed);

    // Clip the message itself the same way the redactor clips strings, so a
    // 1 MB stringified error message can't blow up the row.
    const message = clipMessage(redactLogText(input.message));

    // Ring-buffer entry for this occurrence.
    const newRingEntry: RingBufferEntry = {
      at: new Date().toISOString(),
      excerpt: message.slice(0, 200),
    };

    // Read existing buffer (best-effort) — only used for the recentOccurrences
    // merge. Severity + reopen are decided atomically in the SQL UPSERT below,
    // so a stale read of the buffer is the worst that can happen here.
    //
    // Codex finding #4 — this read is wrapped in its OWN try/catch so a
    // timeout or transient DB failure on the buffer lookup cannot drop the
    // atomic UPSERT below. On failure we fall back to a single-entry buffer
    // (the current occurrence) — the trade-off is one stale buffer write,
    // not a missed alert.
    let existingForBuffer: { recentOccurrences: unknown } | null = null;
    try {
      existingForBuffer = await withTimeout(
        prisma.systemAlert.findUnique({
          where: { fingerprint },
          select: { recentOccurrences: true },
        }),
        RECORD_TIMEOUT_MS,
      );
    } catch (err) {
      // Swallow — buffer continuity is informational. The atomic INSERT
      // below is what makes recordAlert correct.
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[alerts] recentOccurrences read failed (${input.source}:${input.code}): ${errMsg} — proceeding with single-entry buffer`,
      );
    }
    const mergedBuffer = nextRingBuffer(
      existingForBuffer?.recentOccurrences ?? null,
      newRingEntry,
    );

    // Atomic INSERT ... ON CONFLICT (fingerprint). Severity escalates to
    // max() via a CASE expression on the severity-rank ordering. Reopen
    // flips resolvedAt → null and increments reopenCount ONLY when the
    // existing row was resolved. occurrenceCount is incremented in-place.
    // All decisions evaluate against the CURRENT row state — no
    // findUnique-then-upsert race window.
    //
    // EXCLUDED.* refers to the would-have-been-inserted row; the
    // un-qualified column names refer to the existing row.
    const id = randomUUID();
    const contextJson = JSON.stringify(redacted.value);
    const bufferJson = JSON.stringify(mergedBuffer);
    const entityType = input.entityType ?? null;
    const entityId = input.entityId ?? null;

    await withTimeout(
      prisma.$executeRaw`
        INSERT INTO "SystemAlert" (
          "id", "severity", "source", "code", "message",
          "context", "contextTruncated", "fingerprint",
          "occurrenceCount", "firstSeenAt", "lastSeenAt",
          "recentOccurrences", "reopenCount",
          "entityType", "entityId"
        )
        VALUES (
          ${id}, ${input.severity}, ${input.source}, ${input.code}, ${message},
          ${contextJson}::jsonb, ${redacted.truncated}, ${fingerprint},
          1, NOW(), NOW(),
          ${bufferJson}::jsonb, 0,
          ${entityType}, ${entityId}
        )
        ON CONFLICT ("fingerprint") DO UPDATE SET
          "severity" = CASE
            WHEN (CASE "SystemAlert"."severity"
                    WHEN 'CRITICAL' THEN 3
                    WHEN 'ERROR' THEN 2
                    WHEN 'WARN' THEN 1
                    ELSE 0
                  END)
              >= (CASE EXCLUDED."severity"
                    WHEN 'CRITICAL' THEN 3
                    WHEN 'ERROR' THEN 2
                    WHEN 'WARN' THEN 1
                    ELSE 0
                  END)
            THEN "SystemAlert"."severity"
            ELSE EXCLUDED."severity"
          END,
          "occurrenceCount" = "SystemAlert"."occurrenceCount" + 1 + ${pendingIncrement},
          "message" = EXCLUDED."message",
          "context" = EXCLUDED."context",
          "contextTruncated" = EXCLUDED."contextTruncated",
          "lastSeenAt" = NOW(),
          "recentOccurrences" = EXCLUDED."recentOccurrences",
          "resolvedAt" = CASE
            WHEN "SystemAlert"."resolvedAt" IS NOT NULL THEN NULL
            ELSE "SystemAlert"."resolvedAt"
          END,
          "resolvedBy" = CASE
            WHEN "SystemAlert"."resolvedAt" IS NOT NULL THEN NULL
            ELSE "SystemAlert"."resolvedBy"
          END,
          "reopenCount" = CASE
            WHEN "SystemAlert"."resolvedAt" IS NOT NULL
              THEN "SystemAlert"."reopenCount" + 1
            ELSE "SystemAlert"."reopenCount"
          END,
          -- On reopen (was resolved), clear the digest marker so the fresh
          -- incident re-notifies via the next digest. A repeat of a STILL-open
          -- incident keeps its marker, so the digest suppression holds.
          "lastDigestedAt" = CASE
            WHEN "SystemAlert"."resolvedAt" IS NOT NULL THEN NULL
            ELSE "SystemAlert"."lastDigestedAt"
          END,
          "entityType" = COALESCE(EXCLUDED."entityType", "SystemAlert"."entityType"),
          "entityId" = COALESCE(EXCLUDED."entityId", "SystemAlert"."entityId")
      `,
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

export interface ResolveAlertInput {
  source: AlertSource;
  code: AlertCode;
  /** Entity pointer — MUST match what the corresponding recordAlert used, so the
   *  fingerprint (which folds entityType+entityId) resolves the SAME row. */
  entityType?: string;
  entityId?: string;
  /** Audit label for who/what closed the row (defaults to `auto/<source>`). */
  resolvedBy?: string;
  /**
   * Flap guard. Only close the row if it has NOT fired again within this many
   * milliseconds. Callers whose evidence is "the same code path just ran and
   * succeeded" (see lib/alerts/recovery.ts) MUST set this: on a high-churn
   * class a per-run resolve would otherwise thrash — resolve, reopen, resolve —
   * and every reopen clears `lastDigestedAt`, re-notifying the incident by
   * email each time. A caller that positively RE-EVALUATED the condition
   * (yt-dlp pin age, capacity headroom, a successful kill-switch read) has
   * stronger evidence and should leave this unset.
   */
  quietForMs?: number;
  /**
   * Severities this call refuses to close. Weak-evidence callers pass
   * ["CRITICAL"] — see the NEVER_AUTO_RESOLVE reasoning in
   * lib/alerts/auto-resolve.ts. Condition re-evaluators leave it unset,
   * exactly as `checkHeartbeatStaleness` already closes its own CRITICAL.
   */
  excludeSeverities?: readonly AlertSeverity[];
}

/**
 * Resolve (close) the open SystemAlert matched by its (source, code[, entityType,
 * entityId]) fingerprint. The counterpart to {@link recordAlert}: when the
 * condition that fired an entity-scoped alert has recovered, close the row so a
 * LATER genuine recurrence reopens as a fresh incident (recordAlert's ON CONFLICT
 * clears resolvedAt + bumps reopenCount) instead of being deduped against a stale
 * still-open row.
 *
 * Contract (mirrors recordAlert): NEVER throws, bounded by RECORD_TIMEOUT_MS.
 * Only flips rows that are currently open (`resolvedAt IS NULL`) so it is
 * idempotent — a second call on an already-resolved incident is a no-op. Returns
 * the number of rows resolved (0 when there was no open incident).
 */
export async function resolveAlert(input: ResolveAlertInput): Promise<number> {
  try {
    const fingerprint = computeFingerprint(
      input.source,
      input.code,
      input.entityType,
      input.entityId,
    );
    const res = await withTimeout(
      prisma.systemAlert.updateMany({
        where: {
          fingerprint,
          resolvedAt: null,
          ...(input.quietForMs !== undefined
            ? { lastSeenAt: { lt: new Date(Date.now() - input.quietForMs) } }
            : {}),
          ...(input.excludeSeverities?.length
            ? { severity: { notIn: [...input.excludeSeverities] } }
            : {}),
        },
        data: {
          resolvedAt: new Date(),
          resolvedBy: input.resolvedBy ?? `auto/${input.source}`,
        },
      }),
      RECORD_TIMEOUT_MS,
    );
    return res.count;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(
      `[alerts] resolveAlert dropped (${input.source}:${input.code}): ${errMsg}`,
    );
    return 0;
  }
}

export interface ResolveAlertClassInput {
  source: AlertSource;
  code: AlertCode;
  /**
   * Keep the row for THIS entityId open; close every other open row of the
   * class. This is what retires SUPERSEDED entity-scoped conditions.
   *
   * The motivating case: `YT_DLP_PIN_STALE` fingerprints on
   * (source, code, "YtDlpPin", <pinned version>). When the pin is bumped, the
   * condition for the OLD version is gone forever — but so is any call site
   * that could name its fingerprint, because the code only ever knows the
   * CURRENT pin. That row therefore cannot be closed by `resolveAlert` at any
   * call site, ever. Resolving the class (minus the current entity) is the
   * only shape that reaches it.
   */
  exceptEntityId?: string | null;
  resolvedBy?: string;
}

/**
 * Close every open alert of a (source, code) class, regardless of which entity
 * each row is fingerprinted to. Use ONLY where the caller has just
 * re-evaluated the underlying condition and knows it is false for the whole
 * class — not as a bulk version of {@link resolveAlert}.
 *
 * Same contract as `resolveAlert`: never throws, bounded, returns the row
 * count. Deliberately has NO severity backstop, for the same reason
 * `checkHeartbeatStaleness` closes its own CRITICAL: a positively re-evaluated
 * condition is stronger evidence than any severity heuristic.
 */
export async function resolveAlertClass(
  input: ResolveAlertClassInput,
): Promise<number> {
  try {
    const res = await withTimeout(
      prisma.systemAlert.updateMany({
        where: {
          source: input.source,
          code: input.code,
          resolvedAt: null,
          ...(input.exceptEntityId
            ? { NOT: { entityId: input.exceptEntityId } }
            : {}),
        },
        data: {
          resolvedAt: new Date(),
          resolvedBy: input.resolvedBy ?? `auto/${input.source}`,
        },
      }),
      RECORD_TIMEOUT_MS,
    );
    return res.count;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(
      `[alerts] resolveAlertClass dropped (${input.source}:${input.code}): ${errMsg}`,
    );
    return 0;
  }
}

/** Match the redactor's MAX_STRING_LEN so messages don't bypass the cap. */
function clipMessage(s: string): string {
  const MAX = 2_048;
  if (s.length <= MAX) return s;
  return s.slice(0, MAX) + `…[${s.length - MAX} chars clipped]`;
}
