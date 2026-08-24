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
import { after, NextRequest, NextResponse } from "next/server";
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
        // DEFERRED, and it has to be. Ingest goes through the SAME
        // `outstandProvider.syncPosts` the regular sync uses — upsert dedupe,
        // pay snapshot, milestones and the no-fake-zero metrics guard all come
        // with it — but that sync is SLOW: `GET /posts/{id}/analytics` measured
        // ~1.2s against the live API, so the 191-post account this feature
        // exists for needs roughly 4 MINUTES. Outstand's request timeout is 30s
        // and it redelivers 5x on anything else, so running the ingest inline
        // would guarantee a timeout, five redeliveries, and five overlapping
        // full syncs of the same account.
        //
        // `after()` returns the 200 first and keeps the function alive for the
        // work, which is also what closes the ceiling the previous `ponytail:`
        // note in lib/providers/outstand-import.ts warned about — now
        // unavoidable, because the connect import is no longer capped at a
        // 30-day window and pulls the whole back catalogue.
        after(async () => {
          try {
            const result = await applyOutstandImportEvent(
              event,
              data as OutstandImportEventData,
            );
            console.log(
              `[outstand-webhook] ${event} ingest finished:`,
              JSON.stringify(result),
            );
          } catch (err) {
            console.error(
              `[outstand-webhook] deferred ${event} ingest failed:`,
              err instanceof Error ? err.message : String(err),
            );
          }
        });
        return NextResponse.json({ ok: true, event, deferred: true });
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
