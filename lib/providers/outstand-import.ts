/**
 * OUTSTAND — historical post import (the back-catalogue leg of connecting).
 *
 * WHY THIS EXISTS. Post for Me back-filled a creator's whole catalogue on
 * connect: on production, 17,970 of 24,737 PFM-sourced `PlatformPost` rows
 * (73%) are posts Ripple never published. Outstand's `GET /posts` returns only
 * posts CREATED THROUGH OUTSTAND (see `outstandProvider.syncPosts`), so without
 * an explicit import a migrated creator's analytics collapse to just what
 * Ripple posted after the switch. Outstand has a real historical import; this
 * module drives it.
 *
 * ── The API, from Outstand's own docs (www.outstand.so/docs, 2026-08-20) ──
 *   POST /v1/social-accounts/{id}/imports              → 202, queues a job
 *   GET  /v1/social-accounts/{id}/imports              → the account's jobs
 *   GET  /v1/social-accounts/{id}/imports/{importId}   → one job
 *
 * The POST body takes exactly three OPTIONAL fields — these names and formats
 * are documented, not inferred, and a wrong name would be SILENTLY IGNORED and
 * import the entire back catalogue:
 *   since  string, ISO-8601 date-time  "posts published after this timestamp"
 *   until  string, ISO-8601 date-time  "posts published before this timestamp"
 *   limit  integer, 0 < n <= 1000      "maximum number of posts to import"
 *
 * A queued job echoes them back (`since`/`until`/`limit` are null when the body
 * was empty), which is what {@link queueOutstandHistoryImport} asserts on: if
 * we sent a window and the job comes back unscoped, that is logged LOUDLY
 * rather than left to look like a success.
 *
 * ── The webhook is account-blind ─────────────────────────────────────────────
 * `import.completed` / `import.failed` carry ONLY `data.import_id` — no
 * socialAccountId — and the job-status route needs the social account id in its
 * PATH, so the event cannot be resolved from Outstand alone. We therefore probe
 * our own active Outstand accounts for the job. See
 * {@link resolveImportAccount}.
 */
import axios, { isAxiosError } from "axios";
import type { ConnectedAccount } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { pfmRequest } from "./pfm-request";
import { isPfm429 } from "./pfm-backoff";
import { getApiBase, outstandHeaders, outstandProvider } from "./outstand";

const REQUEST_TIMEOUT_MS = 30_000;

/** Provider string stored on an Outstand-connected `ConnectedAccount`. */
const OUTSTAND_PROVIDER = "OUTSTAND";

/**
 * How far back a connect-time import reaches.
 *
 * Owner's requirement, verbatim: "when a person reconnects their accounts it
 * should sync all their posts from before", and asked how far — "within the
 * last 30 days".
 */
export const IMPORT_WINDOW_DAYS = 30;

/**
 * Per-job post cap. Outstand's documented maximum, so it constrains nothing a
 * 30-day window would otherwise return — it is a blast-radius ceiling, not a
 * business rule.
 */
export const IMPORT_MAX_POSTS = 1000;

/**
 * A connect that repeats inside this window does not re-queue. A creator may
 * reconnect several times in a row (popup closed, wrong account, retry); each
 * of those must NOT spend another full back-catalogue crawl.
 */
const RECENT_IMPORT_MS = 24 * 60 * 60 * 1000;

/** Job states that mean "an import is already in flight for this account". */
const ACTIVE_STATUSES = new Set(["queued", "running", "pending", "processing"]);

/** Import job as Outstand returns it. Every field optional — shape-tolerant on
 *  purpose, exactly like the rest of the Outstand client. */
export interface OutstandImportJob {
  id?: string | null;
  orgId?: string | null;
  socialAccountId?: string | null;
  status?: string | null;
  since?: string | null;
  until?: string | null;
  limit?: number | null;
  imported?: number | null;
  skipped?: number | null;
  failed?: number | null;
  error?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  completedAt?: string | null;
}

/** `data` of an `import.completed` / `import.failed` webhook event. */
export interface OutstandImportEventData {
  import_id?: unknown;
  status?: string | null;
  imported?: number | null;
  skipped?: number | null;
  failed?: number | null;
  error?: string | null;
}

// ─── Window ──────────────────────────────────────────────────────────────────

/**
 * The 30-day window as Outstand wants it: ISO-8601 date-times.
 *
 * `until` is `now` rather than open-ended so the job is a closed interval and
 * the echo check below can prove BOTH bounds were accepted.
 */
export function buildImportWindow(now: Date = new Date()): {
  since: string;
  until: string;
} {
  const since = new Date(now.getTime() - IMPORT_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return { since: since.toISOString(), until: now.toISOString() };
}

// ─── Client ──────────────────────────────────────────────────────────────────

function importsPath(providerAccountId: string): string {
  return `${getApiBase()}/social-accounts/${encodeURIComponent(providerAccountId)}/imports`;
}

/** Pull `data` out of Outstand's `{success, data}` envelope, list-tolerant. */
function unwrapJobList(body: unknown): OutstandImportJob[] {
  const data = (body as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? (data as OutstandImportJob[]) : [];
}

function unwrapJob(body: unknown): OutstandImportJob | null {
  const data = (body as { data?: unknown } | null)?.data;
  return data && typeof data === "object" && !Array.isArray(data)
    ? (data as OutstandImportJob)
    : null;
}

/** Every import job Outstand holds for one social account. */
export async function listOutstandImports(
  providerAccountId: string,
): Promise<OutstandImportJob[]> {
  const res = await pfmRequest(() =>
    axios.get<unknown>(importsPath(providerAccountId), {
      headers: outstandHeaders(),
      timeout: REQUEST_TIMEOUT_MS,
    }),
  );
  return unwrapJobList(res.data);
}

/**
 * One import job, or null when this (account, import) pair is not a match.
 *
 * A 404 is the DOCUMENTED answer for an unknown account ("Social account not
 * found"), and is exactly what the resolver below relies on to walk past a
 * non-matching account — so it is swallowed to null rather than thrown.
 */
export async function getOutstandImport(
  providerAccountId: string,
  importId: string,
): Promise<OutstandImportJob | null> {
  try {
    const res = await pfmRequest(() =>
      axios.get<unknown>(
        `${importsPath(providerAccountId)}/${encodeURIComponent(importId)}`,
        { headers: outstandHeaders(), timeout: REQUEST_TIMEOUT_MS },
      ),
    );
    return unwrapJob(res.data);
  } catch (err) {
    if (isAxiosError(err) && (err.response?.status === 404 || err.response?.status === 400)) {
      return null;
    }
    throw err;
  }
}

// ─── Queue ───────────────────────────────────────────────────────────────────

export type QueueSkipReason = "already-running" | "recently-imported";

export interface QueueImportResult {
  queued: boolean;
  /** Set only when `queued` is false. */
  reason?: QueueSkipReason;
  job?: OutstandImportJob | null;
}

/**
 * IDEMPOTENCY — is an import for this account already in flight or freshly
 * done? Outstand exposes no natural idempotency key on `POST /imports`, so the
 * job list IS the ledger: we read it before writing.
 */
function existingImportSkipReason(
  jobs: OutstandImportJob[],
  now: Date,
): QueueSkipReason | null {
  for (const job of jobs) {
    const status = (job.status ?? "").toLowerCase();
    if (ACTIVE_STATUSES.has(status)) return "already-running";
    const stamp = job.completedAt ?? job.createdAt;
    const at = stamp ? Date.parse(stamp) : NaN;
    if (Number.isFinite(at) && now.getTime() - at < RECENT_IMPORT_MS) {
      return "recently-imported";
    }
  }
  return null;
}

/**
 * Queue a 30-day historical import for one Outstand social account.
 *
 * THROWS on a failed queue — the caller decides whether that is fatal. The
 * connect path ({@link requestOutstandHistoryImport}) never lets it be.
 */
export async function queueOutstandHistoryImport(
  providerAccountId: string,
  now: Date = new Date(),
): Promise<QueueImportResult> {
  const existing = await listOutstandImports(providerAccountId);
  const skip = existingImportSkipReason(existing, now);
  if (skip) {
    console.log(
      `[outstand-import] account=${providerAccountId} skipped (${skip}) — not re-queueing`,
    );
    return { queued: false, reason: skip };
  }

  const window = buildImportWindow(now);
  const body = { ...window, limit: IMPORT_MAX_POSTS };
  // NON-IDEMPOTENT: this POST queues a real crawl and Outstand exposes no
  // idempotency key, so only a 429 (definitively "not accepted") may retry. A
  // 5xx or timeout is ambiguous — the job may already exist — and auto-retrying
  // it would queue the same import twice. Same reasoning as the create-post
  // call in lib/providers/outstand.ts.
  const res = await pfmRequest(
    () =>
      axios.post<unknown>(importsPath(providerAccountId), body, {
        headers: outstandHeaders(),
        timeout: REQUEST_TIMEOUT_MS,
      }),
    { shouldRetry: isPfm429 },
  );
  const job = unwrapJob(res.data);

  // ECHO CHECK. A queued job reports back the window it was created with. An
  // unscoped echo means Outstand ignored our body — which would import the
  // ENTIRE back catalogue while looking like a clean success. Loud, not silent.
  if (job && (job.since == null || job.until == null)) {
    console.error(
      `[outstand-import] account=${providerAccountId} job=${job.id ?? "?"} ` +
        `queued UNSCOPED — sent since=${window.since} until=${window.until} but ` +
        `the job echoed since=${String(job.since)} until=${String(job.until)}. ` +
        `Outstand did not honour the ${IMPORT_WINDOW_DAYS}-day window; this ` +
        `import will pull more history than requested.`,
    );
  } else {
    console.log(
      `[outstand-import] account=${providerAccountId} job=${job?.id ?? "?"} ` +
        `queued for ${IMPORT_WINDOW_DAYS}d (${window.since} → ${window.until})`,
    );
  }
  return { queued: true, job };
}

/**
 * THE CONNECT-PATH ENTRY POINT — fire this right after the ConnectedAccount row
 * is written by the Outstand OAuth callback.
 *
 * Contract, in order of importance:
 *   1. It NEVER throws and never rejects. Connecting an account must not fail
 *      because a back-catalogue crawl could not be queued.
 *   2. A failure is LOGGED, not swallowed silently, and is retryable — either
 *      by the creator simply reconnecting, or in bulk via
 *      `scripts/backfill-outstand-history-import.ts`, which targets exactly the
 *      accounts that have no import job.
 *   3. It does not block: the caller may `void` it. Outstand queues server-side
 *      and the round trip takes minutes; the browser must not wait.
 */
export async function requestOutstandHistoryImport(
  account: Pick<ConnectedAccount, "id" | "provider" | "providerAccountId">,
  now: Date = new Date(),
): Promise<QueueImportResult> {
  if (account.provider !== OUTSTAND_PROVIDER || !account.providerAccountId) {
    return { queued: false };
  }
  try {
    return await queueOutstandHistoryImport(account.providerAccountId, now);
  } catch (err) {
    console.error(
      `[outstand-import] FAILED to queue history import for account ${account.id} ` +
        `(outstand ${account.providerAccountId}) — the connect itself succeeded. ` +
        `Retry with: npx tsx scripts/backfill-outstand-history-import.ts --apply. Cause:`,
      err instanceof Error ? err.message : err,
    );
    return { queued: false };
  }
}

// ─── Webhook ingest ──────────────────────────────────────────────────────────

/**
 * Cap on the account scan below. A ceiling, not a filter: production holds 11
 * Outstand accounts, so it is unreachable today and exists only so a future
 * corpus can never turn one webhook into thousands of API calls.
 */
const MAX_ACCOUNTS_SCANNED = 100;

/**
 * Find the ConnectedAccount an `import_id` belongs to.
 *
 * The webhook payload has no socialAccountId and the job-status route needs one
 * in its path, so there is no direct lookup: we ask each of our own active
 * Outstand accounts whether this job is theirs, and stop at the first 200 whose
 * `data.id` matches. A non-matching pair answers 404 (documented), which
 * {@link getOutstandImport} turns into null.
 *
 * ponytail: O(active Outstand accounts) cheap GETs per import webhook, worst
 * case, on a per-connect event. If Outstand ever adds socialAccountId to the
 * webhook payload, or ConnectedAccount gains a metadata column to persist
 * importId → accountId at queue time, replace this scan with a direct lookup.
 */
export async function resolveImportAccount(
  importId: string,
): Promise<{ account: ConnectedAccount; job: OutstandImportJob } | null> {
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      provider: OUTSTAND_PROVIDER,
      providerAccountId: { not: null },
      disconnectedAt: null,
    },
    orderBy: { updatedAt: "desc" },
    take: MAX_ACCOUNTS_SCANNED,
  });
  for (const account of accounts) {
    let job: OutstandImportJob | null = null;
    try {
      job = await getOutstandImport(account.providerAccountId!, importId);
    } catch (err) {
      // A transient read failure must not abort the scan — the right account
      // may still be further down the list.
      console.warn(
        `[outstand-import] job lookup failed for account ${account.id}:`,
        err instanceof Error ? err.message : err,
      );
      continue;
    }
    if (job && job.id === importId) return { account, job };
  }
  return null;
}

export interface ImportEventResult {
  /** Rows settled by the follow-up sync. */
  synced: number;
  /** Set when the event could not be attributed to one of our accounts. */
  unmatched?: boolean;
}

/**
 * Handle `import.completed` / `import.failed`.
 *
 * INGEST REUSES `outstandProvider.syncPosts` DELIBERATELY. There is exactly one
 * path from Outstand's posts into `PlatformPost`, and it already carries every
 * guarantee this feature needs:
 *   - dedupe on the `connectedAccountId_platformPostId` upsert key, so a
 *     redelivered webhook (Outstand retries 5x) and a re-import both settle the
 *     same rows instead of duplicating them;
 *   - the pay snapshot, milestone seeding and view-history heartbeat;
 *   - and THE METRICS GUARD — `buildMetricsUpdate` / `hasWritableMetrics` from
 *     lib/metrics/metrics-update.ts, which writes a metric column ONLY for a
 *     usable POSITIVE number and re-asserts `viewsFrozen: false`,
 *     `excludeFromEarnings: false`, `markedIrrelevantAt: null` at write time.
 *     Imported posts carry view counts and 263 live campaigns pay on views;
 *     `PlatformPost.viewCount` is `Int @default(0)` with no null state, so a
 *     fabricated zero silently UNDERPAYS a creator. A second ingest path here
 *     is exactly how that zero would get written, which is why there isn't one.
 *
 * `import.failed` still syncs: its documented `status: "partial"` means some
 * posts DID import, and abandoning them would lose real history. A total
 * failure simply syncs nothing new.
 *
 * ponytail: this runs INSIDE the 30s webhook request. The account scan plus a
 * sync of today's largest Outstand account (60 posts) lands around 15s, so the
 * ceiling is not hit — but `syncPosts` is capped at 200 analytics calls, and an
 * account near that cap would exceed 30s and make Outstand redeliver. Nothing
 * corrupts if it does (every write is an idempotent upsert; it just costs the
 * API calls again). If an account ever grows past ~100 posts, move this behind
 * `after()` from next/server so the 200 is returned before the sync starts.
 */
export async function applyOutstandImportEvent(
  event: string,
  data: OutstandImportEventData,
): Promise<ImportEventResult> {
  const importId = typeof data.import_id === "string" ? data.import_id.trim() : "";
  if (!importId) {
    console.warn(`[outstand-import] ${event} with no import_id — ignored`);
    return { synced: 0, unmatched: true };
  }
  if (event === "import.failed") {
    console.error(
      `[outstand-import] import ${importId} reported ${data.status ?? "failed"}: ` +
        `${data.error ?? "no error message"} ` +
        `(imported=${data.imported ?? 0} skipped=${data.skipped ?? 0} failed=${data.failed ?? 0})`,
    );
  }
  // Nothing landed — no reason to spend a full sync.
  if ((data.imported ?? 0) <= 0) return { synced: 0 };

  const match = await resolveImportAccount(importId);
  if (!match) {
    console.warn(
      `[outstand-import] ${event} import=${importId} could not be matched to a ` +
        `connected account — no ingest. It will settle on the account's next sync.`,
    );
    return { synced: 0, unmatched: true };
  }
  const { synced } = await outstandProvider.syncPosts(match.account);
  console.log(
    `[outstand-import] ${event} import=${importId} account=${match.account.id} ` +
      `reported imported=${data.imported ?? 0} → synced=${synced} PlatformPost rows`,
  );
  return { synced };
}
