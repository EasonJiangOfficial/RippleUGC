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
 *       funds_refunded / cancelled / bounced_back / charged_back → FAILED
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
    case "funds_refunded":
    case "cancelled":
    case "bounced_back":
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
 * Never throws; all errors are logged and swallowed so the webhook endpoint
 * can still return 200 (Wise will retry only on non-2xx).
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
