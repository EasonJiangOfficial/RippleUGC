/**
 * POST /api/webhooks/wise
 *
 * Wise notifications endpoint. Configure this URL in the Wise dashboard under
 * Settings → Webhooks. Wise signs each delivery with RSA-SHA256; we verify against
 * the public key published at wise.com/public-keys/notifications/{mode}, choosing
 * the key by the STORED transaction environment (or both env keys when unknown).
 *
 * Response contract:
 *   - missing / genuinely-invalid signature            → 401 (Wise won't retry)
 *   - key-fetch INFRA failure (timeout/429/5xx/malformed) → 503 (retryable — Wise
 *     redelivers; a 401 here would LOSE the event to a transient outage)
 *   - malformed / unexpected JSON (after a valid sig)   → 400
 *   - business no-op or success                          → 200
 *   - infra/DB/notification failure during processing    → 500 (Wise redelivers)
 *
 * We AWAIT the handler (never fire-and-forget — on Vercel an un-awaited promise can
 * be frozen/lost). Double-processing on redelivery is made safe by the deliveryId
 * dedup + the idempotent guarded transitions + the exactly-once notification outbox.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  handleWiseWebhookEvent,
  verifyWiseWebhook,
} from "@/lib/payout/wise-webhook";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const rawBody = await req.text();
  const signature = req.headers.get("x-signature-sha256") ?? "";
  const deliveryId = req.headers.get("x-delivery-id") ?? undefined;

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 401 });
  }

  const verdict = await verifyWiseWebhook(rawBody, signature);
  if (verdict.status === "infra_error") {
    // G9(3): we could NOT obtain the verification key (timeout / 429 / 5xx /
    // malformed). This is NOT proof the signature is bad — return a retryable 5xx
    // so Wise redelivers, rather than 401-ing (which would drop the event).
    console.error("[webhooks/wise] key-fetch infra failure — returning 503 for redelivery", {
      deliveryId,
      detail: verdict.detail,
    });
    return NextResponse.json(
      { error: "Signature verification temporarily unavailable" },
      { status: 503 },
    );
  }
  if (verdict.status === "invalid") {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event: unknown;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (
    !event ||
    typeof event !== "object" ||
    typeof (event as { event_type?: unknown }).event_type !== "string"
  ) {
    return NextResponse.json({ error: "Unexpected payload" }, { status: 400 });
  }

  // Codex G6(F6): AWAIT processing. An infra/DB/notification failure PROPAGATES from
  // the handler → we return 500 so Wise redelivers; a business no-op returns cleanly → 200.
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
