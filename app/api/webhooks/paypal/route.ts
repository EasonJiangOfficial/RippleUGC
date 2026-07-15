/**
 * POST /api/webhooks/paypal
 *
 * Public webhook receiver for PayPal Payouts events. PayPal does not include
 * brand identity in the payload, so we derive the brand by:
 *   1. Reading the raw body text (signature verification needs the exact bytes)
 *   2. Extracting sender_item_id (= our Payment.id) or sender_batch_id
 *      (= "ripple-{paymentId}")
 *   3. Looking up the Payment and its brandId
 *   4. Loading that brand's PaymentIntegration to mint a token for signature verification
 *
 * Signature verification calls PayPal's `/v1/notifications/verify-webhook-signature`
 * using a webhook ID configured in env:
 *   - `PAYPAL_WEBHOOK_ID` (sandbox)
 *   - `PAYPAL_WEBHOOK_ID_LIVE` (live)
 *
 * Always returns 200 quickly after dispatching — PayPal aggressively retries
 * non-200 responses, so we only return non-200 for invalid signatures or
 * obviously malformed bodies.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import {
  getAccessToken,
  getPayPalBase,
} from "@/lib/payout/paypal-payouts";
import {
  handlePayPalWebhookEvent,
  verifyPayPalWebhookSignature,
} from "@/lib/payout/paypal-webhook";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const rawBody = await req.text();

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const event = parsed as {
    id?: string;
    event_type?: string;
    resource?: {
      sender_item_id?: string;
      sender_batch_id?: string;
      payout_item?: { sender_item_id?: string };
      batch_header?: {
        sender_batch_header?: { sender_batch_id?: string };
      };
    };
  };

  const paymentId = extractPaymentId(event);
  if (!paymentId) {
    // Can't attribute — ack 200 so PayPal doesn't spin retries forever.
    return NextResponse.json({ ok: true, ignored: "no_payment_id" });
  }

  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { brandId: true },
  });

  if (!payment) {
    return NextResponse.json({ ok: true, ignored: "unknown_payment" });
  }

  // A detached payment (brand deleted → brandId SET NULL) has no brand
  // integration to verify the webhook signature against — ignore it gracefully.
  if (!payment.brandId) {
    return NextResponse.json({ ok: true, ignored: "detached_payment" });
  }

  const integration = await prisma.paymentIntegration.findUnique({
    where: {
      brandId_provider: { brandId: payment.brandId, provider: "PAYPAL" },
    },
    select: {
      paypalClientId: true,
      paypalClientSecret: true,
      paypalLive: true,
      status: true,
    },
  });

  if (
    !integration ||
    !integration.paypalClientId ||
    !integration.paypalClientSecret
  ) {
    return NextResponse.json(
      { error: "Brand integration missing" },
      { status: 400 },
    );
  }

  let clientId: string;
  let clientSecret: string;
  try {
    clientId = decrypt(integration.paypalClientId);
    clientSecret = decrypt(integration.paypalClientSecret);
  } catch {
    return NextResponse.json(
      { error: "Integration credentials invalid" },
      { status: 400 },
    );
  }

  const live = integration.paypalLive;
  const base = getPayPalBase(live);
  const webhookId =
    process.env.PAYMENT_MODE === "live" && live
      ? process.env.PAYPAL_WEBHOOK_ID_LIVE
      : process.env.PAYPAL_WEBHOOK_ID;

  if (!webhookId) {
    console.error("[paypal-webhook] PAYPAL_WEBHOOK_ID env not configured");
    return NextResponse.json(
      { error: "Webhook not configured" },
      { status: 500 },
    );
  }

  let accessToken: string;
  try {
    accessToken = await getAccessToken(
      payment.brandId,
      clientId,
      clientSecret,
      live,
    );
  } catch {
    return NextResponse.json(
      { error: "Unable to verify webhook" },
      { status: 502 },
    );
  }

  const headersObj: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    headersObj[key] = value;
  });

  const valid = await verifyPayPalWebhookSignature(
    headersObj,
    rawBody,
    webhookId,
    accessToken,
    base,
  );

  if (!valid) {
    return NextResponse.json(
      { error: "Invalid webhook signature" },
      { status: 400 },
    );
  }

  // Process the verified event. A handler failure here must NOT return non-2xx:
  // PayPal aggressively retries non-200 responses (audit P2-6), and the event
  // is already authenticated + attributed, so a retry would re-run the same
  // handler. Log the failure and ack 200 so PayPal stops redelivering.
  try {
    await handlePayPalWebhookEvent(event);
  } catch (err) {
    console.error(
      `[paypal-webhook] Handler error for event ${event.id ?? "unknown"} (${event.event_type ?? "unknown"}) — acknowledged 200 to stop retries:`,
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json({ ok: true, handlerError: true });
  }

  return NextResponse.json({ ok: true });
}

function extractPaymentId(event: {
  resource?: {
    sender_item_id?: string;
    sender_batch_id?: string;
    payout_item?: { sender_item_id?: string };
    batch_header?: {
      sender_batch_header?: { sender_batch_id?: string };
    };
  };
}): string | null {
  const r = event.resource;
  if (!r) return null;
  const sid = r.sender_item_id ?? r.payout_item?.sender_item_id;
  if (sid && typeof sid === "string") return sid;
  const batchId =
    r.sender_batch_id ?? r.batch_header?.sender_batch_header?.sender_batch_id;
  if (batchId && batchId.startsWith("ripple-")) {
    return batchId.slice("ripple-".length);
  }
  return null;
}
