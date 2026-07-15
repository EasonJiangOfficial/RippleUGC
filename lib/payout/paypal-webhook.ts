/**
 * PayPal webhook event handling for Payouts.
 *
 * Exposes:
 *   - `verifyPayPalWebhookSignature` — calls PayPal's notification verifier
 *     to confirm the event authenticity.
 *   - `handlePayPalWebhookEvent` — dispatches on event_type and updates the
 *     corresponding Payment + PaymentTransaction, dedupes by event ID, and
 *     fans out creator / brand notifications.
 *
 * Dedupe strategy: each handled event ID is appended to
 * `PaymentTransaction.webhookEvents` (JSON array). We skip replays.
 *
 * State machine:
 *   PENDING/APPROVED/SENT → SUCCEEDED → CONFIRMED
 *   PENDING/APPROVED/SENT → FAILED/DENIED/RETURNED/BLOCKED → FAILED
 *   SENT (UNCLAIMED) → still SENT, but event appended
 *   CONFIRMED is terminal — we never regress to SENT.
 *   FAILED is terminal — we never regress to another state.
 */
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";

const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Max webhook event entries retained on PaymentTransaction.webhookEvents.
 * PayPal retries aggressively and delivers duplicates, so uncapped growth
 * can bloat the JSON column to hundreds of entries per payment. We keep the
 * most recent MAX_WEBHOOK_EVENTS entries (FIFO drop).
 */
const MAX_WEBHOOK_EVENTS = 50;

interface PayPalVerifyResponse {
  verification_status?: "SUCCESS" | "FAILURE";
}

/**
 * Verifies the webhook signature by POST-ing to PayPal's signature verifier.
 * Requires a valid access token minted from the brand's PayPal credentials
 * and the webhook ID configured on PayPal's side.
 */
export async function verifyPayPalWebhookSignature(
  headers: Record<string, string>,
  body: string,
  webhookId: string,
  accessToken: string,
  baseUrl: string,
): Promise<boolean> {
  const lower: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    lower[key.toLowerCase()] = value;
  }

  const authAlgo = lower["paypal-auth-algo"];
  const certUrl = lower["paypal-cert-url"];
  const transmissionId = lower["paypal-transmission-id"];
  const transmissionSig = lower["paypal-transmission-sig"];
  const transmissionTime = lower["paypal-transmission-time"];

  if (
    !authAlgo ||
    !certUrl ||
    !transmissionId ||
    !transmissionSig ||
    !transmissionTime ||
    !webhookId
  ) {
    return false;
  }

  let webhookEvent: unknown;
  try {
    webhookEvent = JSON.parse(body);
  } catch {
    return false;
  }

  const payload = {
    auth_algo: authAlgo,
    cert_url: certUrl,
    transmission_id: transmissionId,
    transmission_sig: transmissionSig,
    transmission_time: transmissionTime,
    webhook_id: webhookId,
    webhook_event: webhookEvent,
  };

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/v1/notifications/verify-webhook-signature`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return false;
  }

  if (!res.ok) return false;

  try {
    const parsed = (await res.json()) as PayPalVerifyResponse;
    return parsed.verification_status === "SUCCESS";
  } catch {
    return false;
  }
}

interface PayPalWebhookResource {
  payout_batch_id?: string;
  payout_item_id?: string;
  sender_item_id?: string;
  sender_batch_id?: string;
  payout_item?: {
    sender_item_id?: string;
    receiver?: string;
    amount?: { value?: string; currency?: string };
  };
  transaction_status?: string;
  errors?: { message?: string; name?: string };
  batch_header?: {
    payout_batch_id?: string;
    sender_batch_header?: { sender_batch_id?: string };
  };
}

interface PayPalWebhookEvent {
  id?: string;
  event_type?: string;
  resource?: PayPalWebhookResource;
  summary?: string;
  create_time?: string;
}

/**
 * Dispatches a verified webhook event. Safe to call multiple times — dedupes
 * by event ID stored in PaymentTransaction.webhookEvents.
 *
 * Concurrency: the read-check-update for webhookEvents runs inside a
 * Serializable transaction, and Payment status updates are conditional
 * (terminal-state-protected updateMany). A concurrent flood of identical
 * deliveries therefore causes exactly one state change and one notification.
 */
export async function handlePayPalWebhookEvent(
  event: PayPalWebhookEvent,
): Promise<void> {
  try {
    const eventId = event.id;
    const eventType = event.event_type;
    if (!eventId || !eventType) return;

    const paymentId = extractPaymentId(event);
    if (!paymentId) return;

    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        brand: { select: { id: true, name: true, email: true } },
        creator: { select: { id: true, name: true, email: true } },
      },
    });

    if (!payment) return;

    // Resolve the state transition this event wants to perform.
    const decision = classifyEvent(eventType, event);

    const batchId = event.resource?.batch_header?.payout_batch_id ?? null;
    const providerStatus = event.resource?.transaction_status ?? null;

    // Single atomic unit: dedupe + append log + conditional status update.
    //
    // The `updateMany` returns `count: 0` when the Payment has already reached
    // a terminal state, so we avoid regressing CONFIRMED/FAILED and we can
    // use `count === 1` as the single-winner signal for notifications.
    const result = await prisma.$transaction(
      async (tx) => {
        const existingTxn = await tx.paymentTransaction.findUnique({
          where: { paymentId },
        });

        const existingEvents =
          (existingTxn?.webhookEvents as unknown as
            | Array<{ id?: string }>
            | null
            | undefined) ?? [];

        // Dedupe INSIDE the transaction — concurrent duplicates serialize.
        if (existingEvents.some((e) => e?.id === eventId)) {
          return { duplicate: true, statusChanged: false } as const;
        }

        const appendedEvents = [
          ...existingEvents,
          {
            id: eventId,
            type: eventType,
            receivedAt: new Date().toISOString(),
            summary: event.summary ?? null,
          },
        ].slice(-MAX_WEBHOOK_EVENTS);

        await tx.paymentTransaction.upsert({
          where: { paymentId },
          update: {
            webhookEvents: appendedEvents as unknown as never,
            ...(providerStatus ? { providerStatus } : {}),
            ...(batchId ? { providerPayoutId: batchId } : {}),
          },
          create: {
            paymentId,
            provider: "PAYPAL",
            providerStatus: providerStatus ?? undefined,
            providerPayoutId: batchId ?? undefined,
            webhookEvents: appendedEvents as unknown as never,
          },
        });

        // Conditional status transition — protects against terminal regression.
        if (!decision) {
          return { duplicate: false, statusChanged: false } as const;
        }

        if (decision.nextStatus === "CONFIRMED") {
          const { count } = await tx.payment.updateMany({
            where: {
              id: paymentId,
              status: { notIn: ["CONFIRMED", "FAILED"] },
            },
            data: {
              status: "CONFIRMED",
              confirmedAt: new Date(),
            },
          });
          return {
            duplicate: false,
            statusChanged: count === 1,
            kind: "CONFIRMED" as const,
          };
        }

        if (decision.nextStatus === "FAILED") {
          const { count } = await tx.payment.updateMany({
            where: {
              id: paymentId,
              status: { notIn: ["CONFIRMED", "FAILED"] },
            },
            data: {
              status: "FAILED",
              failureReason: decision.reason.slice(0, 500),
            },
          });
          return {
            duplicate: false,
            statusChanged: count === 1,
            kind: "FAILED" as const,
            reason: decision.reason,
          };
        }

        return { duplicate: false, statusChanged: false } as const;
      },
      { isolationLevel: "Serializable" },
    );

    // Fire notifications OUTSIDE the transaction, and only if this caller was
    // the one that actually changed the status.
    if (!result.statusChanged) return;

    // A detached Payment (brand/creator deleted → FK SET NULL) is kept for audit
    // but has no live party to notify — guard every notification on its id.
    if (result.kind === "CONFIRMED") {
      const brandName = payment.brand?.name ?? "the brand";
      if (payment.creatorId) {
        await createNotification({
          userId: payment.creatorId,
          type: "PAYOUT_CONFIRMED",
          title: "Payout delivered",
          body: `Your payout of $${payment.amount.toFixed(2)} from ${brandName} has been delivered.`,
          linkUrl: "/creator/earnings",
        });
      }
    } else if (result.kind === "FAILED") {
      const creatorName = payment.creator?.name ?? "the creator";
      const reason = result.reason;

      if (decision && decision.notify === "REFUNDED") {
        if (payment.brandId) {
          await createNotification({
            userId: payment.brandId,
            type: "PAYOUT_REFUNDED",
            title: "Payout refunded",
            body: "A payout was refunded because the recipient did not claim it within 30 days.",
            linkUrl: "/brand/payments",
          });
        }
      } else {
        if (payment.brandId) {
          await createNotification({
            userId: payment.brandId,
            type: "PAYOUT_FAILED",
            title: "Payout failed",
            body: `Payout to ${creatorName} failed: ${reason}`,
            linkUrl: "/brand/payments",
          });
        }
        if (payment.creatorId) {
          await createNotification({
            userId: payment.creatorId,
            type: "PAYOUT_FAILED",
            title: "Payout attempt failed",
            body: "A payout attempt failed. Please contact the brand to resolve.",
            linkUrl: "/creator/earnings",
          });
        }
      }
    }
  } catch (err: unknown) {
    console.error(
      "[paypal-webhook] handlePayPalWebhookEvent error:",
      err instanceof Error ? err.message : "unknown",
    );
  }
}

type EventDecision =
  | {
      nextStatus: "CONFIRMED";
      notify: "CONFIRMED";
    }
  | {
      nextStatus: "FAILED";
      reason: string;
      notify: "FAILED" | "REFUNDED";
    };

function classifyEvent(
  eventType: string,
  event: PayPalWebhookEvent,
): EventDecision | null {
  switch (eventType) {
    case "PAYMENT.PAYOUTS-ITEM.SUCCEEDED":
      return { nextStatus: "CONFIRMED", notify: "CONFIRMED" };
    case "PAYMENT.PAYOUTS-ITEM.FAILED":
    case "PAYMENT.PAYOUTS-ITEM.DENIED":
    case "PAYMENT.PAYOUTS-ITEM.RETURNED":
    case "PAYMENT.PAYOUTS-ITEM.BLOCKED": {
      const reason =
        event.resource?.errors?.message ||
        event.resource?.errors?.name ||
        event.summary ||
        deriveFailureReason(eventType);
      return { nextStatus: "FAILED", reason, notify: "FAILED" };
    }
    case "PAYMENT.PAYOUTS-ITEM.REFUNDED":
      return {
        nextStatus: "FAILED",
        reason: "Unclaimed after 30 days, refunded",
        notify: "REFUNDED",
      };
    case "PAYMENT.PAYOUTS-ITEM.UNCLAIMED":
    case "PAYMENT.PAYOUTSBATCH.PROCESSING":
    case "PAYMENT.PAYOUTSBATCH.SUCCESS":
    case "PAYMENT.PAYOUTSBATCH.DENIED":
    default:
      return null;
  }
}

function extractPaymentId(event: PayPalWebhookEvent): string | null {
  const resource = event.resource;
  if (!resource) return null;

  const senderItemId = resource.sender_item_id ?? resource.payout_item?.sender_item_id;
  if (senderItemId && typeof senderItemId === "string" && senderItemId.length > 0) {
    return senderItemId;
  }

  const senderBatchId =
    resource.sender_batch_id ??
    resource.batch_header?.sender_batch_header?.sender_batch_id;
  if (senderBatchId && senderBatchId.startsWith("ripple-")) {
    return senderBatchId.slice("ripple-".length);
  }
  return null;
}

function deriveFailureReason(eventType: string | undefined): string {
  switch (eventType) {
    case "PAYMENT.PAYOUTS-ITEM.DENIED":
      return "Payout denied by PayPal";
    case "PAYMENT.PAYOUTS-ITEM.RETURNED":
      return "Payout returned to sender";
    case "PAYMENT.PAYOUTS-ITEM.BLOCKED":
      return "Payout blocked for compliance review";
    case "PAYMENT.PAYOUTS-ITEM.FAILED":
      return "Payout failed";
    default:
      return "Payout failed";
  }
}

