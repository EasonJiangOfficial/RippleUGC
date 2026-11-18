/**
 * Email outbox — post-mortem #12 (codex revision).
 *
 * Producers call `enqueueEmail` which inserts a row with a deterministic
 * `messageKey`. Re-enqueue with the same key is a no-op (returns `deduped:
 * true`) so retries from `sendFailureEmail` (etc.) cannot double-send.
 *
 * A separate BullMQ worker (`worker/email-outbox.ts`) ticks every 60 s and
 * calls `drainOutbox`. The provider call happens THERE — not in the
 * producer's request thread — so a slow Resend call no longer blocks the
 * publish worker.
 *
 * Atomic claim (hardening fix): before any provider call `drainOutbox`
 * flips a row PENDING → `SENDING:<claimedAtMs>:<nonce>` with an optimistic
 * `updateMany` keyed on the row id + THE EXACT STATUS IT READ. Only the single
 * drainer whose claim returns count===1 proceeds, so two overlapping or
 * stalled-redelivered drains can never both send the same row. A row stuck in
 * SENDING (a drainer crashed mid-send) is re-claimed once ITS CLAIM is older
 * than `SENDING_STALE_MS`. (`status` is free-text in the schema, so this needs
 * no migration.)
 *
 * ⚠️ THE STALENESS TEST KEYS ON THE CLAIM, NEVER ON `createdAt`, AND THAT IS A
 * MONEY BUG WHEN IT DOES NOT. `createdAt` is when the mail was ENQUEUED, so on
 * any backlog older than ten minutes — a replica without RESEND_API_KEY skips
 * the drain entirely and one forms in exactly that shape — the "this is a crash
 * orphan" predicate is satisfied the instant a live drainer claims the row, and
 * the claim does not move `createdAt`. Two drainers both got count===1 and both
 * called the provider. Resend's Idempotency-Key hid it; the SES fallback has no
 * idempotency at all, so the documented degraded mode (Resend systemically
 * down) really did deliver a second "you were paid" e-mail. The claim now
 * carries its own timestamp, which the claim itself moves.
 *
 * Fallback policy (THE post-mortem #12 codex revision):
 *   - Resend returns `sent` → mark SENT, store providerMessageId
 *   - Resend returns `definite-failure` (4xx / pre-acceptance 5xx) → try SES
 *   - Resend returns `ambiguous` (timeout, mid-flight 5xx) → mark UNKNOWN
 *     and STOP. SES retry is forbidden in this state because Resend may
 *     have already accepted the message; an SES retry would double-send.
 *     A human resolves UNKNOWN rows via the admin reconciliation path.
 *
 * Silent-fallback watchdog (task #182): when the PRIMARY provider (Resend)
 * returns a SYSTEMIC definite-failure but a FALLBACK (SES) delivers the row,
 * email still goes out — so NO EMAIL_PROVIDER_DOWN fires — yet Resend is
 * effectively down and ~100% of mail is quietly riding SES. `processOutboxRow`
 * raises a throttled WARN (EMAIL_PRIMARY_PROVIDER_DEGRADED) in exactly that
 * case so the degradation can't stay silent again.
 *
 * Suppression: if the recipient's `User.emailDeliveryStatus` is
 * "bounced" or "complained" (set by the Resend webhook in
 * `app/api/resend/webhook/route.ts`), the row is marked FAILED with
 * `lastError = "user-suppressed"` and NO provider is called. This stops
 * a bouncing address from triggering further sends.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { warmupReminderAccounts, warmupReminderSelect } from "@/lib/posts/warmup-reminder-eligibility";
import { computeFingerprint, recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  getProviderChain,
  canDrainEmailOutbox,
  type EmailProvider,
  type EmailProviderSendResult,
} from "./providers";
import { meterUsage } from "@/lib/usage/meter";
import { userAttributionKey, systemAttributionKey } from "@/lib/usage/attribution";

/** Normalise an email to lowercase. Postgres `=` is case-sensitive — a
 * mixed-case address (`Foo@Bar.com`) on the suppression row would never
 * match a lowercased lookup. Always normalise BEFORE we hit the DB
 * (codex revision of post-mortem #13). */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export interface EnqueueEmailInput {
  /** Idempotency key per business event. Format suggestion:
   *  `event-name:entity-id:date` (e.g. `post-success:cabc:userId`). */
  messageKey: string;
  /** Recipient. Stored as-given (the original capitalisation) but
   *  matched against User.email after lowercasing. */
  to: string;
  subject: string;
  html: string;
  /**
   * Cost-dashboard attribution (lib/usage/meter.ts) — the user whose action
   * incurred this send, set by the PRODUCER at enqueue time. NOT always the
   * recipient (`to`) — e.g. a brand's action emailing a creator is owned by
   * the brand. Optional: omitting it means the drain meters the eventual
   * send as system:email-unattributed rather than guessing from `to`.
   *
   * Accepts an explicit `null` as well as being omitted, and they mean the same
   * thing: unattributed. A producer that has a nullable owner in hand (an
   * EditRequest detached from a deleted creator, say) can pass it straight
   * through instead of laundering it into `undefined` at the call site. The
   * write below already normalises both to NULL.
   */
  costOwnerUserId?: string | null;
}

export interface EnqueueEmailResult {
  outboxId: string;
  /** True when an existing row with the same messageKey already existed. */
  deduped: boolean;
}

/**
 * Insert a PENDING outbox row. Idempotent on messageKey — re-calling with
 * the same key returns the existing row with `deduped: true`. Does NOT
 * call any provider; the worker picks the row up on its next tick.
 *
 * Pass `client` (a `$transaction` tx) to insert the outbox row INSIDE the
 * caller's transaction so the enqueue is atomic with the caller's own writes —
 * if the caller's tx rolls back, the row is never inserted (and vice versa). The
 * VA-invite re-send uses this so a failed enqueue rolls back the token rotation
 * (G3). Defaults to the global client for the common fire-and-forget case.
 */
export async function enqueueEmail(
  input: EnqueueEmailInput,
  client: Prisma.TransactionClient = prisma,
): Promise<EnqueueEmailResult> {
  // Try-insert first; on unique-key violation fall back to the existing row.
  // This avoids the read-then-write race where two parallel callers both
  // miss the existing row.
  const existing = await client.emailOutbox.findUnique({
    where: { messageKey: input.messageKey },
    select: { id: true },
  });
  if (existing) {
    return { outboxId: existing.id, deduped: true };
  }

  try {
    const row = await client.emailOutbox.create({
      data: {
        messageKey: input.messageKey,
        to: input.to,
        subject: input.subject,
        htmlBody: input.html,
        status: "PENDING",
        attempts: [] as unknown as Prisma.InputJsonValue,
        costOwnerUserId: input.costOwnerUserId ?? null,
      },
      select: { id: true },
    });
    return { outboxId: row.id, deduped: false };
  } catch (err) {
    // Race: a parallel writer inserted the row between findUnique and
    // create. Look it up again and treat as deduped. (When `client` is a tx
    // that has already aborted, this lookup re-throws — correct: the caller's
    // whole tx must roll back rather than proceed on a half-applied insert.)
    const dup = await client.emailOutbox.findUnique({
      where: { messageKey: input.messageKey },
      select: { id: true },
    });
    if (dup) {
      return { outboxId: dup.id, deduped: true };
    }
    throw err;
  }
}

// ─── Drain ─────────────────────────────────────────────────────────────────

export interface DrainOutboxOptions {
  batchSize?: number;
  /** Override the provider chain for tests. */
  providers?: readonly EmailProvider[];
}

export interface DrainOutboxResult {
  sent: number;
  failed: number;
  unknown: number;
  /** Rows left PENDING after a transient (rate-limit) failure — retried next tick. */
  retried: number;
  /** Rows another drainer had already claimed (lost the optimistic claim race). */
  skipped: number;
}

/**
 * Give up after this many transient (rate-limit/retryable) attempts so a
 * permanently-throttled or otherwise-stuck row doesn't retry forever. At the
 * 60s drain cadence this is ~6 minutes of retrying before the row is FAILED.
 */
const MAX_RETRYABLE_ATTEMPTS = 6;

/**
 * Transient claim state. Set atomically (PENDING → SENDING) before any
 * provider call so two overlapping/stalled-redelivered drains cannot both
 * call `provider.send` on the same row (FIX_TASKS MEDIUM: "Email outbox drain
 * has no atomic PENDING claim"). `status` is a free-text column in the schema
 * (`prisma/schema.prisma` model EmailOutbox) so this new value needs NO
 * migration — only PENDING/SENT/FAILED/UNKNOWN were used before.
 */
const STATUS_SENDING = "SENDING";

/**
 * The first string after every `SENDING…` value: the same text with its last
 * letter moved one up (G to H). Every claim (`SENDING:<ms>:<nonce>`) and the
 * legacy bare `SENDING` sort inside [STATUS_SENDING, SENDING_RANGE_END), and
 * PENDING, SENT, FAILED and UNKNOWN sort outside it. Read from production's
 * en_US.UTF-8 collation on 2026-11-16 and pinned on real Postgres by
 * __tests__/qa/perf/outbox-drain-index.db.test.ts.
 */
const SENDING_RANGE_END = "SENDINH";

/**
 * One claim's transient status: `SENDING:<claimedAtMs>:<nonce>`.
 *
 * The nonce is what makes the CAS below exclusive — two drainers that read the
 * SAME stale value both `updateMany` on it, but they write DIFFERENT values, so
 * exactly one gets count===1. The timestamp is what makes the crash-orphan
 * window honest: it moves with the claim, which `createdAt` never did.
 */
function newSendingClaim(now: number): string {
  return `${STATUS_SENDING}:${now}:${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * When the drainer holding this row claimed it, or `null` for a status that
 * carries no claim time — a legacy bare `SENDING` written before this format
 * (treated as re-claimable; the `createdAt` pre-filter already proved it aged).
 */
function claimedAtOf(status: string): number | null {
  if (!status.startsWith(`${STATUS_SENDING}:`)) return null;
  const ms = Number.parseInt(status.split(":")[1] ?? "", 10);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * A row whose CLAIM is older than this is a crash orphan (the drainer died
 * mid-send) and is safe to re-claim. A healthy drain advances SENDING → a
 * terminal/PENDING state within milliseconds-to-seconds (the per-row loop is
 * fully awaited), so this window cannot collide with a live in-flight send in
 * another replica.
 *
 * ⛔ MEASURED FROM THE CLAIM (`claimedAtOf`), NOT FROM `createdAt` — see the
 * file header. `createdAt` is the ENQUEUE time and never moves, so keying the
 * re-claim on it made every aged row look orphaned the moment it was claimed.
 * The EmailOutbox model has no `claimedAt` column, so the claim time rides in
 * the free-text `status` and needs no migration.
 */
const SENDING_STALE_MS = 10 * 60 * 1000;

interface AttemptRecord {
  provider: string;
  attemptedAt: string;
  status: EmailProviderSendResult["status"] | "user-suppressed";
  providerMessageId?: string;
  error?: string;
  /** Carried through from the provider so the chain-level alert can tell a
   *  systemic outage apart from a single bad recipient (post-mortem #14). */
  failureKind?: "systemic" | "recipient";
}

/** Cast an AttemptRecord[] to Prisma's InputJsonValue. The Prisma generated
 * type is overly strict (requires explicit index signature); our attempt
 * shape is a stable, JSON-safe object so the cast is sound. */
function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

/**
 * Drain PENDING outbox rows. Called by the email-outbox BullMQ worker.
 * Best-effort — a per-row failure does not abort the whole batch.
 */
export async function drainOutbox(
  opts: DrainOutboxOptions = {},
): Promise<DrainOutboxResult> {
  const batchSize = opts.batchSize ?? 50;
  const providers = opts.providers ?? getProviderChain();

  // A replica without the primary email provider must NOT claim rows — it
  // would terminally fail them on the (fallback) SES path and drop the email.
  // Leave them PENDING for a properly-configured replica's next tick. Tests
  // that inject `opts.providers` bypass this real-env gate.
  if (!opts.providers && !canDrainEmailOutbox()) {
    console.warn(
      "[email-outbox] skipping drain — RESEND_API_KEY not set in this replica; leaving rows PENDING for a configured replica.",
    );
    // Ops visibility (Codex review MEDIUM): if rows are genuinely backing up
    // while this replica can't send, a fleet-wide misconfig (no replica has
    // the primary provider) would starve silently. Surface a throttled alert
    // only when there's a real aged backlog — benign skipping stays quiet.
    await maybeAlertOutboxStarvation();
    return { sent: 0, failed: 0, unknown: 0, retried: 0, skipped: 0 };
  }

  // Pick up fresh PENDING rows AND crash-orphaned SENDING rows (a prior
  // drainer claimed them then died before reaching a terminal/PENDING state).
  // The atomic per-row claim below makes selecting SENDING rows safe even if a
  // live drainer is still working one — only the claim winner proceeds.
  const claimCutoff = Date.now() - SENDING_STALE_MS;
  const staleSendingBefore = new Date(claimCutoff);
  const rows = await prisma.emailOutbox.findMany({
    where: {
      OR: [
        { status: "PENDING" },
        // `startsWith` because the claim carries its time and nonce in the
        // value. `createdAt` stays here as the CHEAP PRE-FILTER only (it is
        // half of the `[status, createdAt]` index and it bounds how many
        // in-flight rows can crowd a batch); the claim time below is what
        // actually decides whether a row is a crash orphan.
        //
        // `gte` / `lt` say the same thing as `startsWith` in a form the index
        // can use. A prefix match on text cannot use a btree under the
        // database's en_US collation, so with `startsWith` alone this OR was a
        // sequential scan of every email ever sent, once a minute (20,370 rows
        // and 2,735 buffers to return nothing; 2026-11-16 audit, finding W3).
        // With the range both arms are index scans. `startsWith` stays as the
        // exact filter, so the range can only narrow what is read, never widen
        // what is claimed. See SENDING_RANGE_END.
        {
          status: {
            gte: STATUS_SENDING,
            lt: SENDING_RANGE_END,
            startsWith: STATUS_SENDING,
          },
          createdAt: { lt: staleSendingBefore },
        },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: batchSize,
  });

  let sent = 0;
  let failed = 0;
  let unknown = 0;
  let retried = 0;
  let skipped = 0;

  for (const row of rows) {
    // A LIVE claim, not a crash orphan: another drainer is inside the provider
    // call for this row right now. The `createdAt` pre-filter above cannot tell
    // those apart — on an aged backlog it matches every claimed row — so the
    // claim's own timestamp is what refuses it here, BEFORE the CAS.
    const claimedAt = claimedAtOf(row.status);
    if (claimedAt !== null && claimedAt > claimCutoff) {
      skipped++;
      continue;
    }

    // Atomic claim: flip THIS row from THE EXACT STATUS WE READ to a fresh
    // claim. `updateMany` returns count===1 only for the single drainer that
    // won the row; everyone else gets count===0 and must skip it — no provider
    // call, no double-send. This is the migration-free equivalent of
    // `SELECT … FOR UPDATE SKIP LOCKED`.
    //
    // ⚠️ THE PREDICATE MUST BE A VALUE THE CLAIM ITSELF MOVES. It used to
    // re-state `{PENDING} OR {SENDING ∧ createdAt < stale}` — and a claim never
    // moves `createdAt`, so on an aged row the losing drainer's predicate was
    // still true after the winner wrote it and BOTH sent. Comparing against
    // `row.status` and writing a nonce makes the CAS real for every row age.
    const claim = await prisma.emailOutbox.updateMany({
      where: { id: row.id, status: row.status },
      data: { status: newSendingClaim(Date.now()) },
    });
    if (claim.count !== 1) {
      // Another drainer claimed this row first — leave it to them.
      skipped++;
      continue;
    }

    try {
      const outcome = await processOutboxRow(row, providers);
      if (outcome === "sent") sent++;
      else if (outcome === "failed") failed++;
      else if (outcome === "retry") retried++;
      else unknown++;
    } catch (err) {
      // Should be impossible — processOutboxRow catches its own errors.
      // Record a meta-alert and continue with the next row so one bad
      // record can't poison a full batch.
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.INTERNAL_NOTIFICATIONS,
        code: ALERT_CODES.EMAIL_DELIVERY_FAILED,
        message: err instanceof Error ? err.message : String(err),
        error: err,
        context: { outboxId: row.id, messageKey: row.messageKey },
      });
      failed++;
    }
  }

  if (sent > 0) {
    await resolveEmailProviderDownAfterSuccessfulSend();
  }

  return { sent, failed, unknown, retried, skipped };
}

// Throttle so a keyless replica ticking every 60s can't flood alerts.
let lastStarvationAlertAt = 0;
const STARVATION_ALERT_THROTTLE_MS = 10 * 60 * 1000;

/**
 * When this replica can't drain (no primary provider) AND there is a real,
 * aged PENDING backlog, surface a throttled alert — a fleet-wide misconfig
 * (no replica has the primary provider) would otherwise starve silently.
 * Benign skipping (no backlog, or a configured replica is keeping up) stays
 * quiet. Best-effort; never throws.
 */
async function maybeAlertOutboxStarvation(): Promise<void> {
  const now = Date.now();
  if (now - lastStarvationAlertAt < STARVATION_ALERT_THROTTLE_MS) return;
  try {
    const pending = await prisma.emailOutbox.count({
      where: {
        status: "PENDING",
        createdAt: { lt: new Date(now - 2 * 60 * 1000) },
      },
    });
    if (pending === 0) return;
    lastStarvationAlertAt = now;
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.EMAIL_OUTBOX,
      code: ALERT_CODES.EMAIL_OUTBOX_DRAIN_FAILED,
      message: `Email outbox not draining: ${pending} PENDING row(s) >2min old and this replica lacks RESEND_API_KEY. Ensure at least one worker replica has the primary email provider configured.`,
    });
  } catch {
    /* alerting is best-effort — never block/throw the drain path */
  }
}

// Throttle the "primary systemically failed, delivered via fallback" WARN so a
// steady stream of fallback sends can't hammer recordAlert every 60s drain.
let lastPrimaryDegradedAlertAt = 0;
const PRIMARY_DEGRADED_ALERT_THROTTLE_MS = 10 * 60 * 1000;

/**
 * WARN that the PRIMARY email provider systemically failed but a FALLBACK
 * delivered the message (task #182). Because a provider DID send, no
 * EMAIL_PROVIDER_DOWN fires — so without this the ~100%-fallback state stays
 * completely silent. Throttled + best-effort (never throws on the drain path).
 * The systemic reason (e.g. "domain is not verified") is carried through so the
 * fix — verify the Resend domain + point RESEND_FROM at it — is obvious from
 * the alert itself.
 */
async function maybeAlertPrimaryProviderDegraded(
  primaryName: string,
  fallbackName: string,
  attempts: AttemptRecord[],
): Promise<void> {
  const now = Date.now();
  if (now - lastPrimaryDegradedAlertAt < PRIMARY_DEGRADED_ALERT_THROTTLE_MS) {
    return;
  }
  lastPrimaryDegradedAlertAt = now;
  const systemic = attempts.filter(
    (a) => a.status === "definite-failure" && a.failureKind === "systemic",
  );
  try {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.INTERNAL_NOTIFICATIONS,
      code: ALERT_CODES.EMAIL_PRIMARY_PROVIDER_DEGRADED,
      message: `Primary email provider (${primaryName}) is systemically failing — mail is silently falling back to ${fallbackName}. Verify the Resend domain is verified and RESEND_FROM points at it. Cause: ${describeSystemicChain(systemic)}`,
    });
  } catch {
    /* alerting is best-effort — never block/throw the drain path */
  }
}

async function resolveEmailProviderDownAfterSuccessfulSend(): Promise<void> {
  try {
    await prisma.systemAlert.updateMany({
      where: {
        fingerprint: computeFingerprint(
          ALERT_SOURCES.INTERNAL_NOTIFICATIONS,
          ALERT_CODES.EMAIL_PROVIDER_DOWN,
        ),
        resolvedAt: null,
      },
      data: {
        resolvedAt: new Date(),
        resolvedBy: "system:email-outbox",
      },
    });
  } catch {
    /* alert recovery is best-effort — never block the drain path */
  }
}

type OutboxOutcome = "sent" | "failed" | "unknown" | "retry";

interface OutboxRow {
  id: string;
  messageKey: string;
  to: string;
  subject: string;
  htmlBody: string;
  attempts: unknown;
  /** Cost-dashboard attribution — see EnqueueEmailInput.costOwnerUserId. */
  costOwnerUserId?: string | null;
}

async function processOutboxRow(
  row: OutboxRow,
  providers: readonly EmailProvider[],
): Promise<OutboxOutcome> {
  const attempts: AttemptRecord[] = Array.isArray(row.attempts)
    ? (row.attempts as AttemptRecord[])
    : [];

  if (row.messageKey.startsWith("legacy-resubscribe:")) {
    const { legacyResubscribeStillEligible } = await import("./legacy-paid-migration");
    let eligible: boolean;
    try {
      eligible = await legacyResubscribeStillEligible(row.messageKey, row.to);
    } catch {
      const tries = [...attempts, { provider: "(legacy-resubscribe-recheck)", attemptedAt: new Date().toISOString(), status: "retryable", error: "eligibility-read-failed" } satisfies AttemptRecord];
      const giveUp = tries.filter(a => a.status === "retryable").length >= MAX_RETRYABLE_ATTEMPTS;
      await prisma.emailOutbox.update({ where: { id: row.id }, data: {
        ...(giveUp ? { status: "FAILED", failedAt: new Date() } : { status: "PENDING" }),
        lastError: "legacy-resubscribe-recheck", attempts: toJsonValue(tries),
      } });
      return giveUp ? "failed" : "retry";
    }
    if (!eligible) {
      await prisma.emailOutbox.update({ where: { id: row.id }, data: { status: "FAILED", failedAt: new Date(), lastError: "legacy-resubscribe-ineligible" } });
      return "failed";
    }
  }

  // Recheck persisted ownership at delivery, including old queued reminders.
  if (row.messageKey.startsWith("warmup-reminder:")) {
    const postId = row.messageKey.slice("warmup-reminder:".length);
    const post = postId ? await prisma.scheduledPost.findUnique({
      where: { id: postId }, select: { ...warmupReminderSelect,
        user: { select: { email: true, name: true, emailOnPostReminder: true } },
        campaign: { select: { name: true } },
      },
    }) : null;
    const accounts = warmupReminderAccounts(post);
    if (!post || accounts.length === 0 || !post.user.emailOnPostReminder ||
        !post.user.email || normaliseEmail(post.user.email) !== normaliseEmail(row.to)) {
      await prisma.emailOutbox.update({ where: { id: row.id }, data: {
        status: "FAILED", failedAt: new Date(), lastError: "warmup-ineligible",
      } });
      return "failed";
    }
    // Rebuild old queued HTML: mixed targets may have changed since enqueue.
    // Dynamic import avoids the notifications -> outbox module cycle at load.
    const { renderWarmupReminderHtml } = await import("@/lib/notifications");
    const rendered = renderWarmupReminderHtml(post.id, post.campaign?.name ?? "your campaign", accounts, { firstName: post.user.name });
    row = { ...row, subject: rendered.subject, htmlBody: rendered.html };
  }

  // Daily video target (lib/targets/daily-target-reminders.ts): re-count at
  // SEND time, so a creator who posted after the row was queued is not nagged
  // ("target-met"), and one who turned the switch off, left scope or crossed
  // local midnight is not either ("daily-target-ineligible"). A row that does
  // go out is rendered fresh: today's counts and money, a new unsubscribe
  // token, and the List-Unsubscribe headers only these emails carry.
  let headers: Record<string, string> | undefined;
  if (row.messageKey.startsWith("daily-target:")) {
    // Dynamic import, like the warm-up render above: no module cycle at load.
    const { renderDailyTargetForSend } = await import("@/lib/targets/daily-target-reminders");
    const fresh = await renderDailyTargetForSend(row.messageKey, row.to).catch((err: unknown) => ({
      error: err instanceof Error ? err.message : String(err),
    }));
    if ("error" in fresh) {
      // A failed read (a DB timeout) is not a verdict: back to PENDING for the
      // next drain, on the same retry budget as a throttled provider, instead
      // of a stuck SENDING claim and a meta-alert. The slot's grace hour still
      // bounds it ("daily-target-stale").
      const tries = [...attempts, {
        provider: "(daily-target-recheck)", attemptedAt: new Date().toISOString(), status: "retryable", error: fresh.error,
      } satisfies AttemptRecord];
      const giveUp = tries.filter((a) => a.status === "retryable").length >= MAX_RETRYABLE_ATTEMPTS;
      await prisma.emailOutbox.update({ where: { id: row.id }, data: {
        ...(giveUp ? { status: "FAILED", failedAt: new Date() } : { status: "PENDING" }),
        lastError: `daily-target-recheck: ${fresh.error}`, attempts: toJsonValue(tries),
      } });
      return giveUp ? "failed" : "retry";
    }
    if ("skip" in fresh) {
      await prisma.emailOutbox.update({ where: { id: row.id }, data: {
        status: "FAILED", failedAt: new Date(), lastError: fresh.skip,
      } });
      return "failed";
    }
    row = { ...row, subject: fresh.subject, htmlBody: fresh.html };
    headers = fresh.headers;
  }

  // 1. Suppression check — normalise BOTH sides of the lookup (FIX_TASKS
  // HIGH: "Email suppression silently bypassed for mixed-case stored emails").
  // The query side is lowercased (`normalisedTo`); the stored side is matched
  // case-insensitively via `mode: 'insensitive'` so a verbatim mixed-case
  // registrant (`Foo@Bar.com` in User.email) still matches a lowercased
  // lookup. Without this, a one-sided lowercase makes the whole
  // suppression/bounce/complaint loop a silent no-op for mixed-case users and
  // the outbox keeps emailing a bouncing address. `findFirst` (not
  // `findUnique`) because `mode: 'insensitive'` is only valid on filterable
  // where-clauses; `email` is unique so at most one row matches.
  const normalisedTo = normaliseEmail(row.to);
  const user = await prisma.user.findFirst({
    where: { email: { equals: normalisedTo, mode: "insensitive" } },
    select: { emailDeliveryStatus: true },
  });
  if (user && user.emailDeliveryStatus !== "ok") {
    const attempt: AttemptRecord = {
      provider: "(suppression)",
      attemptedAt: new Date().toISOString(),
      status: "user-suppressed",
      error: `User has emailDeliveryStatus=${user.emailDeliveryStatus}`,
    };
    await prisma.emailOutbox.update({
      where: { id: row.id },
      data: {
        status: "FAILED",
        failedAt: new Date(),
        lastError: "user-suppressed",
        attempts: toJsonValue([...attempts, attempt]),
      },
    });
    return "failed";
  }

  // 2. Walk the provider chain. NEVER fall through on `ambiguous`.
  let sawRetryable = false;
  for (let i = 0; i < providers.length; i++) {
    const provider = providers[i];
    // Captured BEFORE the provider call (cost-dashboard meter.ts contract).
    const attemptOccurredAt = new Date();
    const attemptedAt = attemptOccurredAt.toISOString();
    const result = await provider.send({
      to: row.to,
      subject: row.subject,
      html: row.htmlBody,
      messageKey: row.messageKey,
      ...(headers ? { headers } : {}),
    });

    attempts.push({
      provider: provider.name,
      attemptedAt,
      status: result.status,
      providerMessageId: result.providerMessageId,
      error: result.error,
      failureKind: result.failureKind,
    });

    if (result.status === "sent") {
      await prisma.emailOutbox.update({
        where: { id: row.id },
        data: {
          status: "SENT",
          provider: provider.name,
          providerMessageId: result.providerMessageId ?? null,
          sentAt: new Date(),
          attempts: toJsonValue(attempts),
        },
      });
      // Cost-dashboard metering — one real send. Attributed to the producer's
      // costOwnerUserId set at enqueue (lib/email/outbox.ts enqueueEmail); a
      // row with none set is a shared/background send (never guessed from
      // the recipient — recipient-email joins are historical-estimate-only
      // per the design doc, not a real attribution). Awaited, fail-open.
      await meterUsage({
        attributionKey: row.costOwnerUserId
          ? userAttributionKey(row.costOwnerUserId)
          : systemAttributionKey("email-unattributed"),
        userId: row.costOwnerUserId ?? null,
        occurredAt: attemptOccurredAt,
        provider: "email",
        operation: "send",
        unit: "send",
        quantity: 1,
      });
      // Silent-fallback watchdog (task #182): if we ONLY delivered because an
      // EARLIER (primary) provider SYSTEMICALLY failed, Resend is effectively
      // down and every send is quietly riding the SES fallback. No
      // EMAIL_PROVIDER_DOWN fires (a provider DID send), so surface a throttled
      // WARN. A recipient-specific earlier failure (bad address that the
      // fallback happened to accept) is NOT a degradation and must not alert —
      // hence the `failureKind === "systemic"` gate.
      if (i > 0) {
        const primarySystemic = attempts
          .slice(0, -1)
          .some(
            (a) =>
              a.status === "definite-failure" && a.failureKind === "systemic",
          );
        if (primarySystemic) {
          await maybeAlertPrimaryProviderDegraded(
            providers[0]?.name ?? "resend",
            provider.name,
            attempts,
          );
        }
      }
      return "sent";
    }

    if (result.status === "ambiguous") {
      // CRITICAL — do NOT try the next provider. The current one may
      // have accepted the message before timing out, so a retry would
      // double-send. Operator manually reconciles UNKNOWN rows.
      await prisma.emailOutbox.update({
        where: { id: row.id },
        data: {
          status: "UNKNOWN",
          provider: provider.name,
          lastError: result.error ?? "ambiguous result",
          attempts: toJsonValue(attempts),
        },
      });
      // Surface to admin via SystemAlert so UNKNOWN rows aren't silent.
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.INTERNAL_NOTIFICATIONS,
        code: ALERT_CODES.EMAIL_DELIVERY_FAILED,
        message: `Outbox row left UNKNOWN after ambiguous ${provider.name} result — manual reconciliation required`,
        context: {
          outboxId: row.id,
          messageKey: row.messageKey,
          provider: provider.name,
        },
      });
      return "unknown";
    }

    if (result.status === "retryable") {
      // Transient (rate-limit / throttle) — the request was rejected before
      // send, so it's definitely NOT delivered and safe to retry. Try any
      // remaining providers this pass; if none deliver, the row is left
      // PENDING below for the next 60s drain to retry.
      sawRetryable = true;
      continue;
    }

    // definite-failure → try the next provider in the chain.
  }

  const lastAttempt = attempts[attempts.length - 1];

  // Reached the end of the chain with no `sent` and no `ambiguous`. If any
  // provider was transient/retryable, keep the row PENDING so the next drain
  // tick retries — UNLESS we've exhausted the retry budget. The Resend
  // Idempotency-Key (set in ResendProvider.send) makes a retry double-send
  // safe even if a prior attempt secretly landed. This is the scale fix: a
  // Resend rate-limit burst no longer terminally drops email onto the
  // (currently unavailable) SES fallback.
  if (sawRetryable) {
    const retryableCount = attempts.filter(
      (a) => a.status === "retryable",
    ).length;
    if (retryableCount < MAX_RETRYABLE_ATTEMPTS) {
      await prisma.emailOutbox.update({
        where: { id: row.id },
        // Reset our SENDING claim back to PENDING (no failedAt) so the next
        // 60s drain re-picks it immediately instead of waiting out the stale
        // SENDING window. (Before the atomic claim this row was already
        // PENDING; now we must restore it explicitly.)
        data: {
          status: "PENDING",
          lastError: lastAttempt?.error ?? "retryable provider failure",
          attempts: toJsonValue(attempts),
        },
      });
      return "retry";
    }
    // Retry budget exhausted — give up so a permanently-throttled or stuck
    // row doesn't loop forever.
    await prisma.emailOutbox.update({
      where: { id: row.id },
      data: {
        status: "FAILED",
        failedAt: new Date(),
        lastError: `gave up after ${retryableCount} retryable attempts: ${lastAttempt?.error ?? ""}`.trim(),
        attempts: toJsonValue(attempts),
      },
    });
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.INTERNAL_NOTIFICATIONS,
      code: ALERT_CODES.EMAIL_PROVIDER_DOWN,
      message: `Outbox ${row.id} gave up after ${retryableCount} retryable (rate-limit) attempts — email not delivered`,
      context: { outboxId: row.id, messageKey: row.messageKey, attempts },
    });
    return "failed";
  }

  // All providers returned definite-failure. Mark FAILED (terminal — the row
  // is NEVER re-enqueued; only PENDING/stale-SENDING rows are picked up by the
  // next drain, so a definite-failure cannot retry-storm).
  await prisma.emailOutbox.update({
    where: { id: row.id },
    data: {
      status: "FAILED",
      failedAt: new Date(),
      lastError: lastAttempt?.error ?? "all providers definite-failure",
      attempts: toJsonValue(attempts),
    },
  });

  // Alert routing (post-mortem #14): a single bad/suppressed recipient
  // hard-failing must NOT fire the loud EMAIL_PROVIDER_DOWN ×N as if all email
  // is down. Only a SYSTEMIC failure — a provider unconfigured, or an
  // auth/config 4xx that affects EVERY send — is the real provider-down outage.
  //
  // We treat the chain as systemic only when EVERY provider's definite-failure
  // this pass was systemic. If even one provider would have accepted the
  // payload for a valid recipient (i.e. its failure was recipient-specific),
  // the chain failed because of THIS recipient, not the platform.
  const definiteFailures = attempts.filter(
    (a) => a.status === "definite-failure",
  );
  const allSystemic =
    definiteFailures.length > 0 &&
    definiteFailures.every((a) => a.failureKind === "systemic");

  if (allSystemic) {
    // SYSTEMIC — email is effectively down for everyone (no provider can send).
    // Loud, escalating ERROR. The message names which providers were
    // unconfigured/auth-failed so "fallback is unconfigured" is obvious.
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.INTERNAL_NOTIFICATIONS,
      code: ALERT_CODES.EMAIL_PROVIDER_DOWN,
      message: `All email providers are unavailable (systemic): ${describeSystemicChain(definiteFailures)}. No email can be sent until this is fixed.`,
      context: {
        outboxId: row.id,
        messageKey: row.messageKey,
        attempts,
      },
    });
    return "failed";
  }

  // A rejected payload is not evidence that the recipient address is bad.
  // In particular, Resend's invalid-subject 4xx followed by an SES IAM denial
  // used to produce EMAIL_RECIPIENT_REJECTED for a healthy recipient.
  const subjectFailure = definiteFailures.find((a) => /invalid message subject/i.test(a.error ?? ""));
  if (subjectFailure) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.INTERNAL_NOTIFICATIONS,
      code: ALERT_CODES.EMAIL_DELIVERY_FAILED,
      message: `Email payload rejected by ${subjectFailure.provider}: ${subjectFailure.error}`,
      context: { outboxId: row.id, messageKey: row.messageKey, attempts },
    });
    return "failed";
  }

  // PER-RECIPIENT — at least one provider rejected THIS address (invalid /
  // suppressed / hard-bounced) rather than failing systemically. Email is NOT
  // down; one recipient is bad. Quiet, WARN-level, and ENTITY-SCOPED to the
  // recipient so the fingerprint dedupes per address (and the digest, which
  // only notifies ERROR+, stays silent — no ×135 spam).
  await recordAlert({
    severity: "WARN",
    source: ALERT_SOURCES.INTERNAL_NOTIFICATIONS,
    code: ALERT_CODES.EMAIL_RECIPIENT_REJECTED,
    message: `Email recipient rejected by all providers (not an outage): ${lastAttempt?.error ?? "definite-failure"}`,
    entityType: "email",
    entityId: normaliseEmail(row.to),
    context: {
      outboxId: row.id,
      messageKey: row.messageKey,
      to: row.to,
      attempts,
    },
  });
  return "failed";
}

/** Build a human-readable "resend: <why>; ses: <why>" summary of a systemic
 *  chain failure for the EMAIL_PROVIDER_DOWN alert message. */
function describeSystemicChain(failures: AttemptRecord[]): string {
  return failures
    .map((a) => `${a.provider}: ${a.error ?? "definite-failure"}`)
    .join("; ");
}
