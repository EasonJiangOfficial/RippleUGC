/**
 * POST /api/webhooks/wise
 *
 * Wise notifications endpoint. Configure this URL in the Wise dashboard under
 * Settings → Webhooks. Wise signs each delivery with RSA-SHA256; we verify
 * against the public key published at wise.com/public-keys/notifications/{mode}.
 *
 * Codex G6(F6): we AWAIT the handler and map its outcome — a business no-op
 * (unmatched transfer, unknown event type) returns 200, but an infra/DB failure
 * during processing PROPAGATES and we return 500 so Wise redelivers. Signature
 * failures keep their 401. Double-processing on redelivery is made safe by the
 * deliveryId dedup + the idempotent guarded transitions.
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

  // Codex G6(F6): AWAIT processing (never fire-and-forget — on Vercel an
  // un-awaited promise can be frozen/lost). An infra/DB failure PROPAGATES from the
  // handler → we return 500 so Wise redelivers; a business no-op returns cleanly → 200.
  try {
    await handleWiseWebhookEvent(
      event as Parameters<typeof handleWiseWebhookEvent>[0],
      { deliveryId },
    );
  } catch (err) {
    console.error("[webhooks/wise] processing failed — returning 500 for redelivery", {
      deliveryId,
      err: err instanceof Error ? err.message : "unknown",
    });
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
