/**
 * Wise webhook handler.
 *
 * Wise signs every webhook delivery with RSA-SHA256. The signature is sent in
 * the `X-Signature-SHA256` header (base64), and the public key for
 * verification is published per-environment at:
 *   https://wise.com/public-keys/notifications/live
 *   https://wise.com/public-keys/notifications/sandbox
 *
 * ─── G9 hardening (spec 3.4 / 6.4 / 7.2 / 7.6) ───────────────────────────────
 *  1. Env provenance: the verification key is chosen by the STORED transaction
 *     environment (`Payment.providerEnvironment` / `PaymentTransaction.providerEnvironment`,
 *     stamped at send by A1) — NOT solely the global PAYMENT_MODE. When the
 *     transaction is unknown we verify against BOTH env keys.
 *  2. Key cache: TTL-bounded (not "indefinite"); concurrent cold-start fetches
 *     coalesce to ONE fetch per env; a signature failure forces ONE key refresh
 *     (rotation recovery), throttled so a spammed bad signature can't amplify
 *     into a refetch storm.
 *  3. Key-fetch INFRA failure (timeout / 429 / 5xx / malformed key material) is a
 *     retryable 5xx — NEVER a 401. A 401 tells Wise the event is bad and it is
 *     LOST; a 5xx makes Wise redeliver. A genuine signature mismatch (keys
 *     present, none verify) stays 401.
 *  4. Reversal events (`transfers#payout-failure` / `transfers#refund`) now go
 *     through the SAME delivery-ID dedup as state-changes, so a redelivery cannot
 *     re-alert / re-notify.
 *  5. Notification exactly-once: the status/dedup commit AND the creator/brand
 *     notification intent are written in ONE durable unit — a notification
 *     "outbox" embedded in `PaymentTransaction.webhookEvents`, drained after the
 *     commit. A redelivery COMPLETES a previously-lost notification exactly once
 *     (never suppresses it), and idempotent sinks (`createNotification` dedupeKey,
 *     `recordAlert` fingerprint) mean re-firing never duplicates.
 *  6. Monotonic terminal invariants preserved: FAILED never resurrects to
 *     CONFIRMED; CONFIRMED / FAILED are absorbing.
 *
 * Deduplication: each webhook has an `X-Delivery-Id` header. We persist delivery
 * IDs inside `PaymentTransaction.webhookEvents` (JSON array) and short-circuit on
 * replay.
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import { recordAlert } from "@/lib/alerts/record";
import {
  ALERT_SOURCES,
  ALERT_CODES,
  type AlertSeverity,
  type AlertCode,
} from "@/lib/alerts/registry";

/**
 * Codex G5(F5): Wise states that represent money coming BACK after it left. When one
 * of these arrives for an ALREADY-CONFIRMED Payment (Wise can send funds_refunded
 * AFTER outgoing_payment_sent), the FAILED transition is a no-op (terminal guard),
 * so we alert + notify the brand instead — the status model for a post-CONFIRM
 * reversal is an owner accounting decision, so we NEVER mutate the row here.
 */
const REVERSAL_STATES = new Set([
  "bounced_back",
  "funds_refunded",
  "charged_back",
]);

/**
 * F9 — is `state` a Wise reversal-class state (money coming back after it left)? Used
 * by the CONFIRMED reversal poll backstop (runWiseConfirmedReversalBackstop) to catch a
 * MISSED post-CONFIRM reversal webhook, so a late return is eventually visible.
 */
export function isWiseReversalState(state: string): boolean {
  return REVERSAL_STATES.has(state);
}

// ─── Public-key sourcing: env-aware, TTL cache, coalesced, forced-refresh ─────

export type WiseEnv = "live" | "sandbox";

const WISE_PUBKEY_URLS: Record<WiseEnv, string> = {
  live: "https://wise.com/public-keys/notifications/live",
  sandbox: "https://wise.com/public-keys/notifications/sandbox",
};

/**
 * How long a fetched public key stays cached before it is re-validated. Wise keys
 * are long-lived, but "cached indefinitely" (the G9 gap) means a rotation is never
 * picked up until a process restart. A bounded TTL + the on-failure forced refresh
 * below make rotation self-healing.
 */
const KEY_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6h
const KEY_FETCH_TIMEOUT_MS = 10_000;
/**
 * A signature failure forces at most one key refresh per env per this interval, so
 * a flood of spoofed-signature requests cannot amplify into a Wise-key refetch
 * storm. Rotation recovery only needs one refetch; genuine mismatches then 401
 * cheaply off the cache.
 */
const FORCED_REFRESH_MIN_INTERVAL_MS = 60_000;

interface CachedKey {
  pem: string;
  fetchedAt: number;
}

const keyCache = new Map<WiseEnv, CachedKey>();
const inflightKeyFetch = new Map<WiseEnv, Promise<string>>();
const lastForcedRefreshAt = new Map<WiseEnv, number>();

/**
 * Test / ops seam: drop all cached key material (used by tests, and conceptually by
 * a manual key-rotation runbook). NOT exported on the module's happy path.
 */
export function __clearWiseKeyCache(): void {
  keyCache.clear();
  inflightKeyFetch.clear();
  lastForcedRefreshAt.clear();
}

/**
 * Thrown when we CANNOT obtain usable key material (timeout / 429 / 5xx / malformed).
 * This is an INFRA failure: the caller MUST surface a retryable 5xx, never a 401, so
 * Wise redelivers instead of the event being lost to a false "invalid signature".
 */
export class WiseKeyFetchError extends Error {
  constructor(
    public readonly env: WiseEnv,
    message: string,
  ) {
    super(message);
    this.name = "WiseKeyFetchError";
  }
}

/** A fetched body only counts as a key if it is bracketed PEM material. A truncated
 *  / HTML error page must be treated as infra (retryable), not a signature mismatch. */
function looksLikePem(text: string): boolean {
  return (
    /-----BEGIN [A-Z0-9 ]*KEY-----/.test(text) &&
    /-----END [A-Z0-9 ]*KEY-----/.test(text)
  );
}

async function fetchWisePublicKey(env: WiseEnv): Promise<string> {
  let res: Response;
  try {
    res = await fetch(WISE_PUBKEY_URLS[env], {
      signal: AbortSignal.timeout(KEY_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    // Network error / timeout (AbortError) — retryable infra failure.
    throw new WiseKeyFetchError(
      env,
      `fetch failed: ${err instanceof Error ? err.message : "unknown"}`,
    );
  }
  if (!res.ok) {
    // 429 / 5xx (and any other non-2xx) — retryable infra failure.
    throw new WiseKeyFetchError(env, `unexpected status ${res.status}`);
  }
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    throw new WiseKeyFetchError(
      env,
      `body read failed: ${err instanceof Error ? err.message : "unknown"}`,
    );
  }
  if (!looksLikePem(text)) {
    // Malformed / truncated key material — infra, not a signature mismatch.
    throw new WiseKeyFetchError(env, "malformed public key material");
  }
  return text;
}

/**
 * Get the notification public key for `env`. TTL-cached; concurrent cold-start
 * callers for the same env COALESCE onto one in-flight fetch (spec 7.6).
 * `forceRefresh` drops the cache and re-fetches once (rotation recovery), throttled
 * per env. Throws {@link WiseKeyFetchError} on infra failure.
 */
async function getWisePublicKey(
  env: WiseEnv,
  opts: { forceRefresh?: boolean } = {},
): Promise<string> {
  if (opts.forceRefresh) {
    const last = lastForcedRefreshAt.get(env) ?? 0;
    if (Date.now() - last >= FORCED_REFRESH_MIN_INTERVAL_MS) {
      lastForcedRefreshAt.set(env, Date.now());
      keyCache.delete(env);
    }
    // else: throttled — fall through and serve the cached key (no refetch storm).
  }

  const cached = keyCache.get(env);
  if (cached && Date.now() - cached.fetchedAt < KEY_CACHE_TTL_MS) {
    return cached.pem;
  }

  // Coalesce: the FIRST cold-start caller starts the fetch; concurrent callers
  // await the same promise so we fetch each env's key at most once per cold start.
  let inflight = inflightKeyFetch.get(env);
  if (!inflight) {
    inflight = (async () => {
      try {
        const pem = await fetchWisePublicKey(env);
        keyCache.set(env, { pem, fetchedAt: Date.now() });
        return pem;
      } finally {
        inflightKeyFetch.delete(env);
      }
    })();
    inflightKeyFetch.set(env, inflight);
  }
  return inflight;
}

/**
 * Verifies a Wise webhook signature using RSA-SHA256.
 * The signature header is a base64-encoded signature over the raw request body.
 */
export function verifyWiseSignature(
  rawBody: string,
  signatureHeader: string,
  publicKeyPem: string,
): boolean {
  if (!signatureHeader || !publicKeyPem) return false;

  try {
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(rawBody);
    verifier.end();
    return verifier.verify(publicKeyPem, signatureHeader, "base64");
  } catch {
    return false;
  }
}

/**
 * Best-effort transfer id extracted from the UNTRUSTED raw body, used ONLY to select
 * which env's key to verify against. Trusting it for key SELECTION is safe: an
 * attacker who lies about the transfer id still can't produce a body that verifies
 * against Wise's key, and an unknown id falls back to verifying against BOTH keys.
 */
function bestEffortTransferId(rawBody: string): string | null {
  try {
    const parsed = JSON.parse(rawBody) as { data?: unknown };
    return transferIdFromResource(parsed?.data);
  } catch {
    return null;
  }
}

/**
 * Resolve the STORED environment for the transaction this webhook is about (spec 3.4:
 * env provenance). Returns the concrete env stamped at send time, or null when the
 * transaction is unknown → the caller verifies against both env keys. Best-effort:
 * any lookup error also falls back to "unknown".
 */
export async function resolveWebhookEnvironment(
  rawBody: string,
): Promise<WiseEnv | null> {
  const transferId = bestEffortTransferId(rawBody);
  if (!transferId) return null;
  try {
    const payment = await prisma.payment.findFirst({
      where: {
        provider: "WISE",
        OR: [
          { providerPayoutId: transferId },
          { transaction: { providerPayoutId: transferId } },
        ],
      },
      select: {
        providerEnvironment: true,
        transaction: { select: { providerEnvironment: true } },
      },
    });
    const env =
      payment?.providerEnvironment ??
      payment?.transaction?.providerEnvironment ??
      null;
    if (env === "LIVE") return "live";
    if (env === "SANDBOX") return "sandbox";
    return null;
  } catch {
    return null;
  }
}

export type WiseVerifyResult =
  | { status: "valid" }
  | { status: "invalid" }
  | { status: "infra_error"; detail: string };

interface VerifyPass {
  matched: boolean;
  infra: boolean;
  infraDetail: string;
}

async function tryVerifyAgainst(
  rawBody: string,
  signatureHeader: string,
  candidates: readonly WiseEnv[],
  forceRefresh: boolean,
): Promise<VerifyPass> {
  let infra = false;
  let infraDetail = "";
  for (const env of candidates) {
    let pem: string;
    try {
      pem = await getWisePublicKey(env, { forceRefresh });
    } catch (err) {
      if (err instanceof WiseKeyFetchError) {
        infra = true;
        infraDetail = err.message;
        continue;
      }
      throw err;
    }
    if (verifyWiseSignature(rawBody, signatureHeader, pem)) {
      return { matched: true, infra, infraDetail };
    }
  }
  return { matched: false, infra, infraDetail };
}

/**
 * Verify a Wise webhook over its RAW body, choosing the key by the stored
 * transaction environment (or both env keys when unknown). See the module header
 * (G9 hardening) for the full contract. Distinguishes:
 *   - valid        → signature verified            → route 200 path
 *   - invalid      → keys present, none verified    → route 401 (genuine mismatch)
 *   - infra_error  → could not obtain a needed key  → route 5xx (Wise redelivers)
 */
export async function verifyWiseWebhook(
  rawBody: string,
  signatureHeader: string,
): Promise<WiseVerifyResult> {
  if (!signatureHeader) return { status: "invalid" };

  const env = await resolveWebhookEnvironment(rawBody);
  const candidates: readonly WiseEnv[] = env ? [env] : ["live", "sandbox"];

  // Pass 1: cached (or first cold) keys.
  const pass1 = await tryVerifyAgainst(rawBody, signatureHeader, candidates, false);
  if (pass1.matched) return { status: "valid" };

  // Pass 2: force ONE refresh + retry — recovers a rotated key (and a transient
  // fetch blip). Throttled inside getWisePublicKey so it can't refetch-storm.
  const pass2 = await tryVerifyAgainst(rawBody, signatureHeader, candidates, true);
  if (pass2.matched) return { status: "valid" };

  // Nothing verified. If the FINAL pass could not even obtain a key for some
  // candidate env, we cannot prove the signature is bad → retryable 5xx, never a
  // 401 that would lose the event. Only a clean "every key fetched, none matched"
  // is a genuine signature mismatch → 401.
  if (pass2.infra) {
    return { status: "infra_error", detail: pass2.infraDetail || pass1.infraDetail };
  }
  return { status: "invalid" };
}

// ───────────────────────────────────────────────────────────────────────────

interface WiseStateChangeEvent {
  event_type: "transfers#state-change";
  data: {
    resource: {
      id: number | string;
      type?: string;
      profile_id?: number;
      account_id?: number;
    };
    current_state: string;
    previous_state?: string;
    customer_transaction_id?: string;
    occurred_at?: string;
  };
}

interface WiseGenericEvent {
  event_type: string;
  data?: Record<string, unknown>;
  delivery_id?: string;
}

type WiseEvent = WiseStateChangeEvent | WiseGenericEvent;

// ─── Notification outbox (durable, embedded in webhookEvents) ────────────────
//
// Spec 5 ("Notification outbox → redelivery completes exactly once"). We cannot add
// a Prisma table from this unit, so the outbox lives INSIDE the JSON we already
// write transactionally with the state change: each processed delivery record can
// carry the PENDING notification/alert INTENTS it produced. The drain (after the
// commit) fires them and flips them DONE. Because the intent is durable + atomic
// with the dedup commit, a crash before delivery leaves it PENDING, and any
// redelivery re-drains and COMPLETES it — exactly once, thanks to the idempotent
// sinks (createNotification dedupeKey / recordAlert fingerprint).

type OutboxStatus = "PENDING" | "DONE";

interface NotificationEffect {
  kind: "notification";
  /** Idempotency key; also passed as createNotification `dedupeKey`. */
  key: string;
  status: OutboxStatus;
  userId: string;
  type: string;
  title: string;
  body: string;
  linkUrl: string;
}

interface AlertEffect {
  kind: "alert";
  key: string;
  status: OutboxStatus;
  severity: AlertSeverity;
  code: AlertCode;
  message: string;
  entityId: string;
  context: Record<string, unknown>;
}

type OutboxEffect = NotificationEffect | AlertEffect;

interface WebhookEventRecord {
  deliveryId?: string;
  eventType?: string;
  state?: string;
  receivedAt: string;
  /** Notification/alert intents produced by this delivery (the outbox). */
  effects?: OutboxEffect[];
}

/**
 * Max webhook event entries retained on PaymentTransaction.webhookEvents.
 * Wise retries on non-2xx and can also replay deliveries after outages, so
 * uncapped growth would bloat the JSON column. Keep the most recent 50.
 */
const MAX_WEBHOOK_EVENTS = 50;

function normaliseEvents(raw: unknown): WebhookEventRecord[] {
  return Array.isArray(raw) ? (raw as WebhookEventRecord[]) : [];
}

function isDuplicateDelivery(
  webhookEvents: WebhookEventRecord[],
  deliveryId: string | undefined,
): boolean {
  if (!deliveryId) return false;
  return webhookEvents.some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    return entry.deliveryId === deliveryId;
  });
}

function appendDelivery(
  webhookEvents: WebhookEventRecord[],
  record: WebhookEventRecord,
): WebhookEventRecord[] {
  const next = [...webhookEvents, record];
  // Cap to the most recent N entries to prevent unbounded JSON growth under
  // delivery replays / retry storms.
  return next.length > MAX_WEBHOOK_EVENTS
    ? next.slice(-MAX_WEBHOOK_EVENTS)
    : next;
}

/** Collect PENDING outbox effects across all delivery records (dedup by key). */
function collectPendingEffects(events: WebhookEventRecord[]): OutboxEffect[] {
  const seen = new Set<string>();
  const out: OutboxEffect[] = [];
  for (const rec of events) {
    if (!rec?.effects) continue;
    for (const eff of rec.effects) {
      if (eff.status !== "PENDING") continue;
      if (seen.has(eff.key)) continue;
      seen.add(eff.key);
      out.push(eff);
    }
  }
  return out;
}

/** Fire a single outbox effect against its idempotent sink. Throws on a genuine
 *  delivery failure so the drain leaves it PENDING for a redelivery to complete. */
async function fireEffect(effect: OutboxEffect): Promise<void> {
  if (effect.kind === "notification") {
    const res = await createNotification({
      userId: effect.userId,
      type: effect.type,
      title: effect.title,
      body: effect.body,
      linkUrl: effect.linkUrl,
      dedupeKey: effect.key,
    });
    // `ok === false` is a genuine persistence failure — retry via redelivery.
    // (A deduped no-op returns ok:true; a void/undefined test double is treated
    // as success so notification delivery stays best-effort under mocks.)
    if (res?.ok === false) {
      throw new Error(`notification delivery failed: ${res.error ?? "unknown"}`);
    }
    return;
  }
  await recordAlert({
    severity: effect.severity,
    source: ALERT_SOURCES.API_WISE_WEBHOOK,
    code: effect.code,
    message: effect.message,
    entityType: "payment",
    entityId: effect.entityId,
    context: effect.context,
  });
}

/**
 * Drain the durable notification outbox for one payment. Reads PENDING effects,
 * fires them (idempotently), then marks the successfully-fired ones DONE. If any
 * effect fails to fire it is left PENDING and the error propagates → the route
 * returns 5xx → Wise redelivers → the drain completes it exactly once.
 */
async function drainWiseNotificationOutbox(paymentId: string): Promise<void> {
  const pending = await prisma.$transaction(async (db) => {
    const txn = await db.paymentTransaction.findUnique({ where: { paymentId } });
    return collectPendingEffects(normaliseEvents(txn?.webhookEvents));
  });
  if (pending.length === 0) return;

  const dispatched: string[] = [];
  let firstError: unknown = null;
  for (const effect of pending) {
    try {
      await fireEffect(effect);
      dispatched.push(effect.key);
    } catch (err) {
      firstError = firstError ?? err;
    }
  }

  if (dispatched.length > 0) {
    const done = new Set(dispatched);
    // L1 (spec 3.4/§5): the mark-DONE is a READ-MODIFY-WRITE of the WHOLE webhookEvents JSON
    // blob (re-read here, mutate matched effects → DONE, overwrite). It MUST run at the SAME
    // Serializable isolation as the append transactions (the initial-delivery + reversal
    // upserts) — otherwise a concurrent redelivery that APPENDS a new delivery record between
    // this re-read and the full-blob overwrite would be silently CLOBBERED (its new PENDING
    // effects lost, a notification dropped). Under Serializable, PostgreSQL SSI detects the
    // read/write conflict on the row and aborts one side; the loser retries/redelivers and the
    // drain completes exactly once against the idempotent sinks (dedupeKey / alert fingerprint).
    await prisma.$transaction(
      async (db) => {
        const txn = await db.paymentTransaction.findUnique({ where: { paymentId } });
        const events = normaliseEvents(txn?.webhookEvents);
        for (const rec of events) {
          if (!rec.effects) continue;
          for (const eff of rec.effects) {
            if (done.has(eff.key)) eff.status = "DONE";
          }
        }
        await db.paymentTransaction.upsert({
          where: { paymentId },
          create: {
            paymentId,
            provider: "WISE",
            webhookEvents: events as unknown as object,
          },
          update: { webhookEvents: events as unknown as object },
        });
      },
      { isolationLevel: "Serializable" },
    );
  }

  if (firstError) throw firstError;
}

/**
 * Maps a Wise transfer state to our internal Payment status.
 * Returns null for states we want to leave unchanged.
 */
export function mapWiseStateToPaymentStatus(
  state: string,
): "CONFIRMED" | "FAILED" | "SENT" | null {
  switch (state) {
    case "outgoing_payment_sent":
      return "CONFIRMED";
    // F9: `bounced_back` is NON-terminal in Wise semantics — a bounce can still be
    // followed by delivery (outgoing_payment_sent → CONFIRMED) OR by a real reversal
    // (funds_refunded → FAILED). Mapping it straight to terminal FAILED was wrong: it
    // froze a row that could still deliver (false-FAILED / duplicate-pay risk) and, when
    // it lands AFTER CONFIRMED, it is handled by the post-CONFIRM reversal alert path
    // (REVERSAL_STATES below). Keep it SENT (non-terminal) so the track backstop + a
    // later terminal webhook resolve it to the real outcome. ONLY funds_refunded /
    // cancelled / charged_back are terminal FAILED.
    case "bounced_back":
      return "SENT";
    case "funds_refunded":
    case "cancelled":
    case "charged_back":
      return "FAILED";
    case "incoming_payment_waiting":
    case "processing":
    case "funds_converted":
      return "SENT";
    default:
      return null;
  }
}

interface HandleOptions {
  deliveryId?: string;
}

/**
 * Core webhook dispatcher — routes a parsed Wise event to the appropriate
 * handler and updates Payment / PaymentTransaction accordingly.
 *
 * Codex G6(F6): distinguishes an INFRA/DB failure from a BUSINESS no-op.
 *   - Business no-ops (unmatched transfer, unknown/ignored event type) return
 *     normally → the route returns 200 (Wise won't retry).
 *   - Infra/DB failures during processing (a thrown Prisma error, a notification
 *     delivery failure) PROPAGATE → the route returns 5xx → Wise redelivers.
 *     Double-processing is made safe by the deliveryId dedup + the idempotent
 *     guarded transitions + the exactly-once notification outbox.
 */
export async function handleWiseWebhookEvent(
  event: WiseEvent,
  opts: HandleOptions = {},
): Promise<void> {
  try {
    switch (event.event_type) {
      case "transfers#state-change":
        await handleTransferStateChange(event as WiseStateChangeEvent, opts);
        return;
      case "transfers#payout-failure":
      case "transfers#refund":
        // Codex G5(b): alert-only money-return signals; no status mutation.
        await handleTransferReversalEvent(
          event as WiseGenericEvent,
          event.event_type,
          opts,
        );
        return;
      case "balances#update":
        return; // ignore
      case "transfers#active-cases":
        console.warn("[wise-webhook] active-case received", {
          deliveryId: opts.deliveryId,
        });
        return;
      default:
        console.warn("[wise-webhook] Unhandled event_type", {
          type: event.event_type,
          deliveryId: opts.deliveryId,
        });
        return;
    }
  } catch (err: unknown) {
    console.error("[wise-webhook] handleWiseWebhookEvent failed", {
      deliveryId: opts.deliveryId,
      err: err instanceof Error ? err.message : "unknown",
    });
    // Codex G6(F6): re-throw so the route returns 5xx and Wise redelivers. Business
    // no-ops above return WITHOUT throwing (they never reach this catch).
    throw err;
  }
}

/**
 * Extract a Wise transfer id (as a string) from an event's `data.resource.id`.
 * Returns null when absent/unusable so the caller treats it as an unmatched no-op.
 */
function transferIdFromResource(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const resource = (data as { resource?: { id?: unknown } }).resource;
  const raw = resource?.id;
  if (typeof raw === "number") return String(raw);
  if (typeof raw === "string" && raw.length > 0) return raw;
  return null;
}

/**
 * Codex G5(b)(F5): handle transfers#payout-failure / transfers#refund. Locate the
 * Payment by transferId when possible, then ALERT + notify the brand. NEVER mutate
 * Payment.status (the accounting decision for a reversal is the owner's). An
 * unmatched event (the brand's own unrelated transfer, or one we never recorded)
 * logs + returns cleanly — a business no-op, so the route still 200s.
 *
 * G9(4): the alert + brand notice now go through the delivery-ID dedup + the
 * durable outbox, so a redelivery neither re-alerts nor suppresses a lost notice.
 */
async function handleTransferReversalEvent(
  event: WiseGenericEvent,
  eventType: string,
  opts: HandleOptions,
): Promise<void> {
  const transferIdStr = transferIdFromResource(event.data);

  const payment = transferIdStr
    ? await prisma.payment.findFirst({
        where: {
          provider: "WISE",
          OR: [
            { providerPayoutId: transferIdStr },
            { transaction: { providerPayoutId: transferIdStr } },
          ],
        },
      })
    : null;

  if (!payment) {
    console.warn("[wise-webhook] No matching Payment for reversal event", {
      eventType,
      transferIdStr,
      deliveryId: opts.deliveryId,
    });
    return; // business no-op
  }

  const now = new Date();
  const record: WebhookEventRecord = {
    deliveryId: opts.deliveryId,
    eventType,
    receivedAt: now.toISOString(),
  };

  await prisma.$transaction(
    async (db) => {
      const existingTxn = await db.paymentTransaction.findUnique({
        where: { paymentId: payment.id },
      });
      const currentEvents = normaliseEvents(existingTxn?.webhookEvents);

      // G9(4): dedup reversal events INSIDE the transaction — a redelivery is a no-op.
      if (isDuplicateDelivery(currentEvents, opts.deliveryId)) return;

      const effects: OutboxEffect[] = [
        {
          kind: "alert",
          key: `alert:payout-failure:${payment.id}:${eventType}`,
          status: "PENDING",
          severity: "ERROR",
          code: ALERT_CODES.WISE_PAYOUT_FAILURE_EVENT,
          message: `Wise ${eventType} for payment ${payment.id} (transfer ${transferIdStr}). Alert-only — no status change applied; an operator must reconcile whether the creator's payout must be re-sent or the record adjusted.`,
          entityId: payment.id,
          context: {
            paymentId: payment.id,
            brandId: payment.brandId,
            transferId: transferIdStr,
            eventType,
            paymentStatus: payment.status,
          },
        },
      ];
      if (payment.brandId) {
        effects.push({
          kind: "notification",
          key: `wise-payout-failure:${payment.id}:${eventType}`,
          status: "PENDING",
          userId: payment.brandId,
          type: "PAYMENT_FAILED",
          title: "Wise payout needs attention",
          body: `We received a Wise ${eventType.replace("transfers#", "")} event for a creator payout. Please review this payment: manual reconciliation may be required.`,
          // The list, not `/brand/payments/${payment.id}` — there is no
          // per-payment page (`app/brand/payments/[id]` has never existed), so
          // the deep link this and the two effects below used to build 404'd.
          linkUrl: "/brand/payments",
        });
      }

      const appended = appendDelivery(currentEvents, { ...record, effects });
      await db.paymentTransaction.upsert({
        where: { paymentId: payment.id },
        create: {
          paymentId: payment.id,
          provider: "WISE",
          providerPayoutId: transferIdStr ?? payment.providerPayoutId ?? null,
          webhookEvents: appended as unknown as object,
        },
        update: { webhookEvents: appended as unknown as object },
      });
    },
    { isolationLevel: "Serializable" },
  );

  await drainWiseNotificationOutbox(payment.id);
}

async function handleTransferStateChange(
  event: WiseStateChangeEvent,
  opts: HandleOptions,
): Promise<void> {
  const transferIdRaw = event.data?.resource?.id;
  const state = event.data?.current_state;

  if (!state) return;

  const transferIdStr =
    typeof transferIdRaw === "number"
      ? String(transferIdRaw)
      : typeof transferIdRaw === "string"
        ? transferIdRaw
        : null;

  // Look up the Payment: first by providerPayoutId (Wise transferId), then
  // fall back to PaymentTransaction keyed by the provider payout id. If the
  // webhook includes our customer_transaction_id (paymentId-derived UUID),
  // we can't reverse that hash — rely on providerPayoutId.
  const payment = transferIdStr
    ? await prisma.payment.findFirst({
        where: {
          provider: "WISE",
          OR: [
            { providerPayoutId: transferIdStr },
            { transaction: { providerPayoutId: transferIdStr } },
          ],
        },
      })
    : null;

  if (!payment) {
    // Codex F6: a no-match MUST stay 2xx (the route returns 200 after this void).
    // Two legitimate reasons a state-change no-matches: (1) the brand's OWN Wise
    // account also sends unrelated transfers we never recorded; (2) a race where
    // this event arrives before the batch/manual lane persisted providerPayoutId
    // (F3(a) shrinks that window; the hourly track backstop recovers the status AND
    // now fires the same PAYMENT_CONFIRMED notification — see runWiseBatchTracking).
    // Returning non-2xx here would make Wise retry every unrelated transfer and, on
    // repeated failures, DISABLE the endpoint — so we log and ACK, never error.
    console.warn("[wise-webhook] No matching Payment for transfer", {
      transferIdStr,
      state,
    });
    return;
  }

  const nextStatus = mapWiseStateToPaymentStatus(state);
  const now = new Date();

  const record: WebhookEventRecord = {
    deliveryId: opts.deliveryId,
    eventType: event.event_type,
    state,
    receivedAt: now.toISOString(),
  };

  // Atomic unit: dedupe + conditional status update + durable notification intents.
  // The updateMany calls only fire when Payment is NOT already terminal, so
  // `count === 1` is the single-winner signal that also gates the notification.
  await prisma.$transaction(
    async (db) => {
      const existingTxn = await db.paymentTransaction.findUnique({
        where: { paymentId: payment.id },
      });
      const currentEvents = normaliseEvents(existingTxn?.webhookEvents);

      // Dedupe INSIDE transaction — concurrent duplicates serialize.
      if (isDuplicateDelivery(currentEvents, opts.deliveryId)) return;

      const effects: OutboxEffect[] = [];
      let statusChanged = false;
      let kind: "SENT" | "CONFIRMED" | "FAILED" | null = null;

      if (nextStatus === "SENT") {
        // SENT is a non-terminal progress update; only transition if currently
        // pre-SENT. Wise doesn't have a strict PENDING→SENT ordering so this
        // is more permissive than the terminal cases.
        const { count } = await db.payment.updateMany({
          where: {
            id: payment.id,
            status: { notIn: ["CONFIRMED", "FAILED", "SENT"] },
          },
          data: { status: "SENT" },
        });
        statusChanged = count === 1;
        kind = "SENT";
      } else if (nextStatus === "CONFIRMED") {
        // CONFIRMED can only be reached from non-terminal states. FAILED is
        // terminal: a refunded/cancelled payment (funds_refunded → FAILED) must
        // NOT be re-confirmed by a delayed/out-of-order outgoing_payment_sent —
        // that would credit money never actually sent. (PayPal already excludes
        // FAILED; Wise did not.) Mirror the FAILED-transition guard below.
        const { count } = await db.payment.updateMany({
          where: {
            id: payment.id,
            status: { notIn: ["CONFIRMED", "FAILED"] },
          },
          data: {
            status: "CONFIRMED",
            ...(payment.confirmedAt ? {} : { confirmedAt: now }),
          },
        });
        statusChanged = count === 1;
        kind = "CONFIRMED";
      } else if (nextStatus === "FAILED") {
        // FAILED is terminal and cannot regress from CONFIRMED or another FAILED.
        const { count } = await db.payment.updateMany({
          where: {
            id: payment.id,
            status: { notIn: ["CONFIRMED", "FAILED"] },
          },
          data: {
            status: "FAILED",
            failureReason: `Wise transfer ${state}`,
          },
        });
        statusChanged = count === 1;
        kind = "FAILED";
      }

      // ── Notification intents recorded DURABLY with the state change ──────────
      // A detached Payment (brand/creator deleted → FK SET NULL) is kept for audit
      // but has no live party to notify — guard every intent on its id.
      if (statusChanged && kind === "CONFIRMED" && payment.creatorId) {
        effects.push({
          kind: "notification",
          key: `wise-confirmed:${payment.id}`,
          status: "PENDING",
          userId: payment.creatorId,
          type: "PAYMENT_CONFIRMED",
          title: "Payment received",
          body: `Your payout of $${payment.amount.toFixed(2)} ${payment.currency} has been confirmed.`,
          linkUrl: "/finances",
        });
      } else if (statusChanged && kind === "FAILED" && payment.brandId) {
        effects.push({
          kind: "notification",
          key: `wise-failed:${payment.id}`,
          status: "PENDING",
          userId: payment.brandId,
          type: "PAYMENT_FAILED",
          title: "Payout failed",
          body: `A Wise payout to your creator did not complete (${state}). Please review and retry.`,
          linkUrl: "/brand/payments",
        });
      }

      // Codex G5(a)(F5): a reversal-class state whose transition was BLOCKED
      // (statusChanged=false) because the row is already terminal. When that terminal
      // state is CONFIRMED, this is a POST-CONFIRM reversal — money we already showed
      // the creator as paid came back. We NEVER mutate status (owner accounting
      // decision), but we alert (CRITICAL) + notify the brand. Recorded DURABLY here
      // (atomic with the dedup) so a redelivery completes a lost notice exactly once.
      if (!statusChanged && REVERSAL_STATES.has(state)) {
        const current = await db.payment.findUnique({
          where: { id: payment.id },
          select: { status: true },
        });
        if (current?.status === "CONFIRMED") {
          effects.push({
            kind: "alert",
            key: `alert:reversed-post-confirm:${payment.id}:${state}`,
            status: "PENDING",
            severity: "CRITICAL",
            code: ALERT_CODES.WISE_PAYOUT_REVERSED_POST_CONFIRM,
            message: `Wise reversal "${state}" arrived for payment ${payment.id} (transfer ${transferIdStr}) that is ALREADY CONFIRMED — money shown to the creator as paid was returned/charged back. The row is left CONFIRMED (reversal accounting is an owner decision); manual remediation required.`,
            entityId: payment.id,
            context: {
              paymentId: payment.id,
              brandId: payment.brandId,
              transferId: transferIdStr,
              state,
              amount: payment.amount != null ? String(payment.amount) : null,
              currency: payment.currency,
            },
          });
          if (payment.brandId) {
            effects.push({
              kind: "notification",
              key: `wise-reversed:${payment.id}:${state}`,
              status: "PENDING",
              userId: payment.brandId,
              type: "PAYMENT_FAILED",
              title: "Creator payout reversed",
              body: `A Wise payout that already completed for a creator was reversed (${state}). The money was returned but the creator still shows as paid. Please review and remediate manually.`,
              linkUrl: "/brand/payments",
            });
          }
        }
      }

      const appended = appendDelivery(currentEvents, {
        ...record,
        effects: effects.length ? effects : undefined,
      });

      await db.paymentTransaction.upsert({
        where: { paymentId: payment.id },
        create: {
          paymentId: payment.id,
          provider: "WISE",
          providerPayoutId: transferIdStr ?? payment.providerPayoutId ?? null,
          providerStatus: state,
          webhookEvents: appended as unknown as object,
        },
        update: {
          providerStatus: state,
          webhookEvents: appended as unknown as object,
        },
      });
    },
    { isolationLevel: "Serializable" },
  );

  // Fire the durable outbox OUTSIDE the transaction. On the initial delivery this
  // dispatches the fresh intent; on a redelivery (deduped above) it COMPLETES any
  // still-PENDING intent exactly once — never suppressing a lost notification.
  await drainWiseNotificationOutbox(payment.id);
}
