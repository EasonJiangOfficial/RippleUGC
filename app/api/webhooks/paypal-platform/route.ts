/**
 * POST /api/webhooks/paypal-platform
 *
 * Escrow epic (U4, round 2 — H7/H8). Public webhook receiver for RIPPLE'S
 * OWN PayPal REST app (a distinct app/credential pair from any brand's own
 * PayPal integration — see lib/payout/platform-credentials.ts) — a
 * SEPARATE route + SEPARATE webhook ID from the existing brand-scoped
 * `app/api/webhooks/paypal`. Every event that arrives here is inherently a
 * platform-scoped (escrow disbursement) event; no per-event brand lookup is
 * needed to attribute it, unlike the brand-scoped route.
 *
 * Signature verification reuses `verifyPayPalWebhookSignature`
 * (lib/payout/paypal-webhook.ts) VERBATIM against `PLATFORM_PAYPAL_WEBHOOK_ID`
 * (a new, additive env var — see .env.example) using an access token minted
 * from the PLATFORM credentials.
 *
 * Always returns 200 quickly after dispatching — PayPal aggressively
 * retries non-200 responses, so this only returns non-200 for an invalid
 * signature or an obviously malformed body.
 */
import { NextRequest, NextResponse } from "next/server";
import { getAccessToken, getPayPalBase } from "@/lib/payout/paypal-payouts";
import { verifyPayPalWebhookSignature } from "@/lib/payout/paypal-webhook";
import { getPlatformPayPalCredentials } from "@/lib/payout/platform-credentials";
import {
  handlePlatformPayPalWebhookEvent,
  type PlatformPayPalWebhookEvent,
} from "@/lib/escrow/paypal-webhook";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const rawBody = await req.text();

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const event = parsed as PlatformPayPalWebhookEvent;

  const platformCreds = getPlatformPayPalCredentials();
  if (!platformCreds.configured) {
    // Fail closed but ack 200 — an unconfigured platform app means this
    // webhook was never validly reachable; no brand/payment is at risk
    // from acking an event we can't process anyway.
    console.error("[escrow-paypal-webhook] Platform PayPal credentials not configured");
    return NextResponse.json({ ok: true, ignored: "not_configured" });
  }

  const webhookId = process.env.PLATFORM_PAYPAL_WEBHOOK_ID;
  if (!webhookId) {
    console.error("[escrow-paypal-webhook] PLATFORM_PAYPAL_WEBHOOK_ID env not configured");
    return NextResponse.json({ error: "Webhook not configured" }, { status: 500 });
  }

  const { clientId, clientSecret, mode } = platformCreds.value;
  const live = mode === "live";
  const base = getPayPalBase(live);

  let accessToken: string;
  try {
    // Cache-key sentinel — same idiom as sendPayPalPayoutWithCredentials's
    // PLATFORM_TOKEN_CACHE_KEY, kept LOCAL here (not exported) since this is
    // the only other platform-credential PayPal auth call site.
    accessToken = await getAccessToken("__platform__", clientId, clientSecret, live);
  } catch {
    return NextResponse.json({ error: "Unable to verify webhook" }, { status: 502 });
  }

  const headersObj: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    headersObj[key] = value;
  });

  const valid = await verifyPayPalWebhookSignature(headersObj, rawBody, webhookId, accessToken, base);
  if (!valid) {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 400 });
  }

  // Process the verified event. A handler failure must NOT return non-2xx —
  // the event is already authenticated, and PayPal would just redeliver the
  // identical payload into the same failure. Log + ack 200.
  try {
    await handlePlatformPayPalWebhookEvent(event);
  } catch (err) {
    console.error(
      `[escrow-paypal-webhook] Handler error for event ${event.id ?? "unknown"} (${event.event_type ?? "unknown"}) — acknowledged 200 to stop retries:`,
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json({ ok: true, handlerError: true });
  }

  return NextResponse.json({ ok: true });
}
