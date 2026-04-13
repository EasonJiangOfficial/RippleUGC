/**
 * POST /api/webhooks/wise
 *
 * Wise notifications endpoint. Configure this URL in the Wise dashboard under
 * Settings → Webhooks. Wise signs each delivery with RSA-SHA256; we verify
 * against the public key published at wise.com/public-keys/notifications/{mode}.
 *
 * We always return 200 once the signature verifies — retries on non-2xx would
 * cause the brand's webhook queue to back up. Internal processing failures are
 * logged but never surfaced to Wise.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  handleWiseWebhookEvent,
  verifyWiseSignatureAsync,
} from "@/lib/payout/wise-webhook";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const rawBody = await req.text();
  const signature = req.headers.get("x-signature-sha256") ?? "";
  const deliveryId = req.headers.get("x-delivery-id") ?? undefined;

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 401 });
  }

  const valid = await verifyWiseSignatureAsync(rawBody, signature);
  if (!valid) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event: unknown;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!event || typeof event !== "object" || typeof (event as { event_type?: unknown }).event_type !== "string") {
    return NextResponse.json({ error: "Unexpected payload" }, { status: 400 });
  }

  // Process asynchronously so Wise gets a fast ACK. Failures are logged inside
  // handleWiseWebhookEvent; we never let them leak.
  handleWiseWebhookEvent(event as Parameters<typeof handleWiseWebhookEvent>[0], {
    deliveryId,
  }).catch((err) => {
    console.error("[webhooks/wise] dispatch failed", {
      deliveryId,
      err: err instanceof Error ? err.message : "unknown",
    });
  });

  return NextResponse.json({ ok: true });
}
