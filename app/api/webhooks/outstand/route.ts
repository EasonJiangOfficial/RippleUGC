/**
 * POST /api/webhooks/outstand
 *
 * Outstand webhook receiver — the return leg of publishing. Without it a post
 * goes live on-platform and Ripple never hears about it, so the creator sits
 * on "pending" forever.
 *
 * Register at:  https://www.rippleugc.com/api/webhooks/outstand
 * Events:       post.published, post.error, account.token_expired,
 *               import.completed, import.failed
 * Then set the printed signing secret as OUTSTAND_WEBHOOK_SECRET and redeploy.
 *
 * ── SECURITY ─────────────────────────────────────────────────────────────
 * `X-Outstand-Signature: sha256=<hex>` is an HMAC-SHA256 over the RAW request
 * body. We read the body as text and verify BEFORE parsing, because a
 * re-serialized JSON body would not reproduce the same bytes.
 *
 * FAIL CLOSED: with OUTSTAND_WEBHOOK_SECRET unset we reject everything (503).
 * This endpoint can mark a creator's post PUBLISHED, so an unverified caller
 * could lie about it — accepting unsigned events "until the secret is
 * configured" is not an option.
 *
 * ── RETRIES / IDEMPOTENCY ────────────────────────────────────────────────
 * Outstand retries up to 5 times (10s → 5min backoff, 30s timeout) unless we
 * return 2xx, so the same event WILL arrive more than once. Every write in
 * lib/providers/outstand-reconcile.ts is an atomic conditional claim against
 * the row's current status, so a redelivery updates zero rows. See that
 * module's docblock.
 *
 * Post for Me's webhook (app/api/webhooks/post-for-me/route.ts) is untouched —
 * both providers coexist behind NON_ADMIN_PROVIDER.
 */
import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";
import {
  applyOutstandPostEvent,
  applyOutstandTokenExpired,
  type OutstandEnvelope,
  type OutstandPostEventData,
  type OutstandTokenExpiredData,
} from "@/lib/providers/outstand-reconcile";
import {
  applyOutstandImportEvent,
  type OutstandImportEventData,
} from "@/lib/providers/outstand-import";

/**
 * Constant-time compare of `sha256=<hex>` against our own HMAC of the raw
 * body. A plain `!==` is a timing oracle. Length is checked first because
 * timingSafeEqual throws on mismatched buffers; leaking the length of a
 * fixed-width hex digest is not a secret.
 */
export function verifyOutstandSignature(
  rawBody: string,
  header: string | null,
  secret: string,
): boolean {
  if (!header) return false;
  const provided = header.startsWith("sha256=") ? header.slice(7) : header;
  if (!/^[0-9a-fA-F]+$/.test(provided)) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(provided.toLowerCase(), "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  const secret = process.env.OUTSTAND_WEBHOOK_SECRET;
  if (!secret) {
    console.error("[outstand-webhook] OUTSTAND_WEBHOOK_SECRET not configured — rejecting");
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }

  // Raw bytes — the signature is over these, not over a re-serialized object.
  const rawBody = await req.text();
  if (!verifyOutstandSignature(rawBody, req.headers.get("x-outstand-signature"), secret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: OutstandEnvelope;
  try {
    body = JSON.parse(rawBody) as OutstandEnvelope;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const event = typeof body.event === "string" ? body.event : "";
  const data = (body.data ?? {}) as Record<string, unknown>;

  try {
    switch (event) {
      case "post.published":
      case "post.error": {
        const tally = await applyOutstandPostEvent(data as OutstandPostEventData);
        return NextResponse.json({ ok: true, event, ...tally });
      }
      case "account.token_expired": {
        const stamped = await applyOutstandTokenExpired(data as OutstandTokenExpiredData);
        return NextResponse.json({ ok: true, event, stamped });
      }
      case "import.completed":
      case "import.failed": {
        // The back-catalogue leg of connecting. Ingest goes through the SAME
        // `outstandProvider.syncPosts` the regular sync uses, so the upsert
        // dedupe and the no-fake-zero metrics guard apply unchanged — see
        // lib/providers/outstand-import.ts. Safe under Outstand's 5x retries
        // for the same reason every other write here is: the sync upserts.
        const result = await applyOutstandImportEvent(
          event,
          data as OutstandImportEventData,
        );
        return NextResponse.json({ ok: true, event, ...result });
      }
      default:
        // Anything new: acknowledged so Outstand stops retrying.
        return NextResponse.json({ ok: true, ignored: event });
    }
  } catch (err) {
    // The signature already proved the event authentic. Returning 500 makes
    // Outstand redeliver the SAME event five times, which a transient DB error
    // will not survive any better — and the reconciler heals whatever this
    // missed. Log and ack, exactly like the PFM webhook does.
    console.error(
      `[outstand-webhook] handler error for ${event} — acknowledged 200 to stop retries:`,
      err instanceof Error ? err.message : String(err),
    );
    return NextResponse.json({ ok: true, handlerError: true });
  }
}
