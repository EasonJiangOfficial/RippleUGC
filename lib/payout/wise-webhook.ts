/**
 * Wise webhook handler.
 *
 * Wise signs every webhook delivery with RSA-SHA256. The signature is sent in
 * the `X-Signature-SHA256` header (base64), and the public key for
 * verification is published at:
 *   https://wise.com/public-keys/notifications/live
 *   https://wise.com/public-keys/notifications/sandbox
 *
 * We cache the public key in module scope (fetched lazily on first webhook)
 * to avoid refetching per request.
 *
 * Events we care about:
 *   - transfers#state-change:
 *       outgoing_payment_sent → Payment.status = CONFIRMED
 *       funds_refunded / cancelled / charged_back → FAILED (terminal)
 *       bounced_back → SENT (F9: NON-terminal — can still deliver or refund)
 *       (other intermediate states left as SENT)
 *   - balances#update → ignored
 *   - transfers#active-cases → logged but not actioned
 *
 * Deduplication: each webhook has an `X-Delivery-Id` header. We persist the
 * delivery IDs inside `PaymentTransaction.webhookEvents` (JSON array) and
 * short-circuit on replay.
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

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

const WISE_PUBKEY_LIVE = "https://wise.com/public-keys/notifications/live";
const WISE_PUBKEY_SANDBOX = "https://wise.com/public-keys/notifications/sandbox";

/**
 * Max webhook event entries retained on PaymentTransaction.webhookEvents.
 * Wise retries on non-2xx and can also replay deliveries after outages, so
 * uncapped growth would bloat the JSON column. Keep the most recent 50.
 */
const MAX_WEBHOOK_EVENTS = 50;

let cachedPublicKey: string | null = null;
let cachedPublicKeyMode: "live" | "sandbox" | null = null;

function desiredMode(): "live" | "sandbox" {
  return process.env.PAYMENT_MODE === "live" ? "live" : "sandbox";
}

async function fetchWisePublicKey(mode: "live" | "sandbox"): Promise<string> {
  const url = mode === "live" ? WISE_PUBKEY_LIVE : WISE_PUBKEY_SANDBOX;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    throw new Error(`Unable to fetch Wise public key (${res.status})`);
  }
  return res.text();
}

/**
 * Lazily loads & caches the Wise notification public key for the current mode.
 */
async function getWisePublicKey(): Promise<string> {
  const mode = desiredMode();
  if (cachedPublicKey && cachedPublicKeyMode === mode) {
    return cachedPublicKey;
  }
  const key = await fetchWisePublicKey(mode);
  cachedPublicKey = key;
  cachedPublicKeyMode = mode;
  return key;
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
 * Convenience wrapper that fetches the cached Wise public key and verifies.
 */
export async function verifyWiseSignatureAsync(
  rawBody: string,
  signatureHeader: string,
): Promise<boolean> {
  try {
    const key = await getWisePublicKey();
    return verifyWiseSignature(rawBody, signatureHeader, key);
  } catch {
    return false;
  }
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

interface WebhookEventRecord {
  deliveryId?: string;
  eventType?: string;
  state?: string;
  receivedAt: string;
}

function isDuplicateDelivery(
  webhookEvents: unknown,
  deliveryId: string | undefined,
): boolean {
  if (!deliveryId) return false;
  if (!Array.isArray(webhookEvents)) return false;
  return webhookEvents.some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    return (entry as WebhookEventRecord).deliveryId === deliveryId;
  });
}

function appendDelivery(
  webhookEvents: unknown,
  record: WebhookEventRecord,
): WebhookEventRecord[] {
  const existing = Array.isArray(webhookEvents)
    ? (webhookEvents as WebhookEventRecord[])
    : [];
  const next = [...existing, record];
  // Cap to the most recent N entries to prevent unbounded JSON growth
  // under delivery replays / retry storms.
  return next.length > MAX_WEBHOOK_EVENTS
    ? next.slice(-MAX_WEBHOOK_EVENTS)
    : next;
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
 *   - Infra/DB failures during processing (a thrown Prisma error, etc.) PROPAGATE
 *     → the route returns 500 → Wise redelivers. Double-processing is made safe by
 *     the deliveryId dedup + the idempotent guarded transitions.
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
    // Codex G6(F6): re-throw so the route returns 500 and Wise redelivers. Business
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

  await recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.API_WISE_WEBHOOK,
    code: ALERT_CODES.WISE_PAYOUT_FAILURE_EVENT,
    message: `Wise ${eventType} for payment ${payment.id} (transfer ${transferIdStr}). Alert-only — no status change applied; an operator must reconcile whether the creator's payout must be re-sent or the record adjusted.`,
    entityType: "payment",
    entityId: payment.id,
    context: {
      paymentId: payment.id,
      brandId: payment.brandId,
      transferId: transferIdStr,
      eventType,
      paymentStatus: payment.status,
    },
  });

  if (payment.brandId) {
    await createNotification({
      userId: payment.brandId,
      type: "PAYMENT_FAILED",
      title: "Wise payout needs attention",
      body: `We received a Wise ${eventType.replace("transfers#", "")} event for a creator payout. Please review this payment — manual reconciliation may be required.`,
      linkUrl: `/brand/payments/${payment.id}`,
    });
  }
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

  // Atomic unit: dedupe + append log + conditional status update.
  // The updateMany below only fires when Payment is NOT already terminal,
  // so `count === 1` is the single-winner signal.
  const result = await prisma.$transaction(
    async (db) => {
      const existingTxn = await db.paymentTransaction.findUnique({
        where: { paymentId: payment.id },
      });

      const currentEvents = existingTxn?.webhookEvents ?? [];

      // Dedupe INSIDE transaction — concurrent duplicates serialize.
      if (isDuplicateDelivery(currentEvents, opts.deliveryId)) {
        return { duplicate: true, statusChanged: false } as const;
      }

      const appended = appendDelivery(currentEvents, record).slice(
        -MAX_WEBHOOK_EVENTS,
      );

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

      if (!nextStatus) {
        return { duplicate: false, statusChanged: false } as const;
      }

      // SENT is a non-terminal progress update; only transition if currently
      // pre-SENT. Wise doesn't have a strict PENDING→SENT ordering so this
      // is more permissive than the terminal cases.
      if (nextStatus === "SENT") {
        const { count } = await db.payment.updateMany({
          where: {
            id: payment.id,
            status: { notIn: ["CONFIRMED", "FAILED", "SENT"] },
          },
          data: { status: "SENT" },
        });
        return {
          duplicate: false,
          statusChanged: count === 1,
          kind: "SENT" as const,
        };
      }

      if (nextStatus === "CONFIRMED") {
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
        return {
          duplicate: false,
          statusChanged: count === 1,
          kind: "CONFIRMED" as const,
        };
      }

      // FAILED is terminal and cannot regress from CONFIRMED or another
      // FAILED.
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
      return {
        duplicate: false,
        statusChanged: count === 1,
        kind: "FAILED" as const,
      };
    },
    { isolationLevel: "Serializable" },
  );

  // Codex G5(a)(F5): a reversal-class state whose FAILED transition was BLOCKED
  // (statusChanged=false) because the row is already terminal. When that terminal
  // state is CONFIRMED, this is a POST-CONFIRM reversal — money we already showed the
  // creator as paid came back. The FAILED guard leaves CONFIRMED untouched, so without
  // this it is silent. Alert (high-severity) + notify the brand; NEVER mutate status
  // (the accounting decision is the owner's). Skipped on duplicate deliveries. A
  // pre-CONFIRMED bounce (statusChanged=true → row went to FAILED) never enters here,
  // so the existing pre-CONFIRMED bounced_back→FAILED path is byte-identical.
  if (
    !result.duplicate &&
    !result.statusChanged &&
    REVERSAL_STATES.has(state)
  ) {
    const current = await prisma.payment.findUnique({
      where: { id: payment.id },
      select: { status: true },
    });
    if (current?.status === "CONFIRMED") {
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.API_WISE_WEBHOOK,
        code: ALERT_CODES.WISE_PAYOUT_REVERSED_POST_CONFIRM,
        message: `Wise reversal "${state}" arrived for payment ${payment.id} (transfer ${transferIdStr}) that is ALREADY CONFIRMED — money shown to the creator as paid was returned/charged back. The row is left CONFIRMED (reversal accounting is an owner decision); manual remediation required.`,
        entityType: "payment",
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
        await createNotification({
          userId: payment.brandId,
          type: "PAYMENT_FAILED",
          title: "Creator payout reversed",
          body: `A Wise payout that already completed for a creator was reversed (${state}). The money was returned but the creator still shows as paid — please review and remediate manually.`,
          linkUrl: `/brand/payments/${payment.id}`,
        });
      }
    }
  }

  // Fire notifications OUTSIDE the transaction, only when this caller was
  // the one that actually moved the state.
  if (!result.statusChanged) return;

  // A detached Payment (brand/creator deleted → FK SET NULL) is kept for audit
  // but has no live party to notify — guard every notification on its id.
  if (result.kind === "CONFIRMED") {
    if (payment.creatorId) {
      await createNotification({
        userId: payment.creatorId,
        type: "PAYMENT_CONFIRMED",
        title: "Payment received",
        body: `Your payout of $${payment.amount.toFixed(2)} ${payment.currency} has been confirmed.`,
        linkUrl: `/creator/payments`,
      });
    }
  } else if (result.kind === "FAILED") {
    if (payment.brandId) {
      await createNotification({
        userId: payment.brandId,
        type: "PAYMENT_FAILED",
        title: "Payout failed",
        body: `A Wise payout to your creator did not complete (${state}). Please review and retry.`,
        linkUrl: `/brand/payments/${payment.id}`,
      });
    }
  }
}
