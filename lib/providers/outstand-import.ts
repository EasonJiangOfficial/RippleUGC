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
 * WE SEND NONE OF THEM. Every one of those fields NARROWS the crawl, and the
 * connect-time import must be the creator's whole history — so the body is
 * `{}` and the job echoes `since: null, until: null, limit: null`. The echo
 * check in {@link queueOutstandHistoryImport} is therefore INVERTED from what
 * it once was: a job that comes back SCOPED is the loud failure now.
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
import { getApiBase, outstandHeaders, syncOutstandPosts } from "./outstand";

const REQUEST_TIMEOUT_MS = 30_000;

/** Provider string stored on an Outstand-connected `ConnectedAccount`. */
const OUTSTAND_PROVIDER = "OUTSTAND";

/**
 * FULL HISTORY, NOT A WINDOW.
 *
 * Owner, 2026-08-20 (superseding the earlier "within the last 30 days"):
 * "can you run a thing on connecting an account with outstand that syncs all
 * posts ever" / "ignore the 30 day thing I said".
 *
 * So the connect-time import sends NO `since`, NO `until` and NO `limit`.
 * That is not a guess — it is the measured behaviour of the live API:
 *
 *   job RP8Hd, account i5zVB, POST with an EMPTY body
 *     → {since: null, until: null, limit: null, imported: 191, ...}
 *     → GET /posts?social_account_id=i5zVB reaches back to 2026-01-08.
 *
 *   job ElUAJ, account 9VO6Q, POST with {since, until, limit: 1000}
 *     → {since: "2026-07-21", until: "2026-08-20", limit: 1000, imported: 0}
 *
 * Those two jobs ran hours apart against the same org and are the whole
 * argument: the scoped body is what produced the empty import, and the empty
 * body is what produced a creator's real back catalogue.
 *
 * ── THE `limit` CEILING, stated plainly ─────────────────────────────────────
 * Outstand documents `limit` as `0 < n <= 1000`, so a job that SENDS a limit
 * can never import more than 1000 posts. We send none, and the job echoes
 * `limit: null` — i.e. the cap applies to the field, not to an omitted field,
 * and 191 posts imported with no limit set. What could NOT be proven from
 * production is whether an *unset* limit has a server-side ceiling of its own:
 * the largest real account here has 191 posts, well under any plausible cap.
 * {@link IMPORT_CEILING_WATERMARK} therefore logs LOUDLY if an import ever
 * lands on a suspiciously round number, so a silently-truncated back catalogue
 * shows up as a log line instead of as a creator quietly missing history.
 */

/**
 * An imported count at or above this is reported loudly: it is the point where
 * "all posts ever" might actually be "all posts Outstand was willing to give
 * us". Not a limit we impose — a tripwire on one we cannot see.
 */
export const IMPORT_CEILING_WATERMARK = 1000;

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
 * Queue a FULL-history import for one Outstand social account.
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

  // EMPTY BODY = the whole back catalogue. Every field Outstand accepts here
  // (`since`, `until`, `limit`) NARROWS the crawl, and the owner asked for all
  // posts ever, so the correct request is the one that asks for nothing.
  const body = {};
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

  // ECHO CHECK, INVERTED. We asked for everything, so a job that comes back
  // SCOPED means Outstand narrowed the crawl on its own — which is exactly how
  // account 9VO6Q ended up importing 0 posts while its history sat outside the
  // window. Loud, not silent.
  if (job && (job.since != null || job.until != null || job.limit != null)) {
    console.error(
      `[outstand-import] account=${providerAccountId} job=${job.id ?? "?"} ` +
        `queued SCOPED despite an empty body — Outstand applied ` +
        `since=${String(job.since)} until=${String(job.until)} ` +
        `limit=${String(job.limit)}. This import will MISS history older than ` +
        `that window; the creator's back catalogue will be incomplete.`,
    );
  } else {
    console.log(
      `[outstand-import] account=${providerAccountId} job=${job?.id ?? "?"} ` +
        `queued for FULL history (no since/until/limit)`,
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
 * ⚠ ATTRIBUTION IS NOT DURABLE, AND THAT IS A REAL LIMIT.
 * This matches the `import_id` against NOTHING WE STORE. There is no import
 * record in `prisma/schema.prisma` and `ConnectedAccount` has no column for
 * one, so the id is resolved by asking the LIVE Outstand API, per account,
 * every time. Three consequences worth knowing before trusting it:
 *   1. it needs Outstand to be reachable AT WEBHOOK TIME — an outage during
 *      the scan loses the attribution, and the event is acknowledged once;
 *   2. it only sees accounts that are still `disconnectedAt: null`, so a
 *      creator who disconnects between queue and completion can never have
 *      that import ingested;
 *   3. it costs one GET per active Outstand account per import event.
 * None of that bites at today's scale (11 accounts), and the connect-time
 * sync in the OAuth callback now covers the same ground independently, which
 * is why this is documented rather than replaced.
 *
 * ponytail: live probe instead of a stored `importId → accountId`. The durable
 * fix is an additive `OutstandImport` model (importId PK, connectedAccountId,
 * queuedAt) written in `queueOutstandHistoryImport` and read here — a schema
 * migration, deliberately NOT taken in this change. Take it if imports ever
 * need to survive a disconnect or an Outstand outage.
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
 * THE 30s CEILING IS NOW CLOSED. The earlier note here said to move this
 * behind `after()` "if an account ever grows past ~100 posts". Measured against
 * the live API on 2026-08-20: `GET /posts/{id}/analytics` takes ~1.2s, and the
 * largest real account (i5zVB) has 191 published posts — about 4 MINUTES, well
 * past Outstand's 30s request timeout, and the connect import is no longer
 * capped at a 30-day window so accounts only get bigger. The webhook route
 * (app/api/webhooks/outstand/route.ts) therefore calls this inside `after()`
 * and returns the 200 first. Redelivery was always harmless (idempotent
 * upserts); what it was not is free.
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
  // A total failure has nothing new to collect, so it does not buy a sync.
  // `import.completed` ALWAYS syncs, whatever it reports: `imported` counts
  // what THIS crawl added, and a re-import of an account Outstand already
  // holds legitimately reports `imported: 0` while `GET /posts` still returns
  // the full catalogue we have never ingested. The old `imported <= 0` early
  // return is precisely why a completed import could leave an account on
  // "0 posts" — it declined to look.
  if (event === "import.failed" && (data.imported ?? 0) <= 0) {
    return { synced: 0 };
  }

  if ((data.imported ?? 0) >= IMPORT_CEILING_WATERMARK) {
    console.error(
      `[outstand-import] import=${importId} imported=${data.imported} — at or ` +
        `above the ${IMPORT_CEILING_WATERMARK} watermark. "All posts ever" may ` +
        `have been TRUNCATED by a server-side ceiling; this creator's older ` +
        `history may be missing and needs a manual check.`,
    );
  }

  const match = await resolveImportAccount(importId);
  if (!match) {
    // LOUD. An unattributable import is a creator whose whole back catalogue
    // is sitting at Outstand and will never arrive on its own — `resolveImport
    // Account` matches nothing durable (see its docblock), so if the probe
    // cannot place this id, nothing later will either.
    console.error(
      `[outstand-import] UNATTRIBUTED ${event} import=${importId} ` +
        `(imported=${data.imported ?? 0}) — no active Outstand ConnectedAccount ` +
        `claims this job, so NOTHING WAS INGESTED. The posts exist at Outstand ` +
        `and this event will not be redelivered once acknowledged. Repair with: ` +
        `npx tsx scripts/backfill-outstand-history-import.ts --sync --apply`,
    );
    return { synced: 0, unmatched: true };
  }
  // FULL history: this is the connect-time back catalogue, not the recurring
  // refresh, so the 14-day bound must not apply. Still the ONE guarded ingest
  // path — upsert dedupe, pay snapshot, milestones, and the positive-only
  // metrics guard all come with it.
  const { synced } = await syncOutstandPosts(match.account, {
    recentDays: null,
  });
  console.log(
    `[outstand-import] ${event} import=${importId} account=${match.account.id} ` +
      `reported imported=${data.imported ?? 0} → synced=${synced} PlatformPost rows`,
  );
  return { synced };
}
