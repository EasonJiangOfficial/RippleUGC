/**
 * POST /api/resend/webhook — Resend delivery events (post-mortem #13).
 *
 * Resend POSTs delivery events here (bounced / complained / delivered).
 * Bounce + complaint events flip the User.emailDeliveryStatus to "bounced"
 * / "complained" so the suppression check in lib/email/outbox.ts stops
 * sending to that address. The outbox row matching `providerMessageId`
 * is also flipped to FAILED for visibility.
 *
 * Signature verification (Svix-compatible). Resend uses Svix under the hood
 * and sends three headers:
 *   - `svix-id`        — unique message id
 *   - `svix-timestamp` — unix seconds, replay-protection
 *   - `svix-signature` — `v1,<base64 hmac-sha256 of "<id>.<ts>.<body>">`
 * We HMAC-verify with the shared secret from `RESEND_WEBHOOK_SECRET`. A
 * mismatched or missing signature returns 401 — no DB writes happen.
 *
 * Replay protection (#35): the HMAC folds `svix-timestamp` into the signed
 * payload, but that only proves the timestamp wasn't tampered with — nothing
 * previously checked it was RECENT, so a captured (id, timestamp, signature,
 * body) tuple stayed replayable forever. We now enforce Svix's documented
 * tolerance window (5 minutes either side of "now") and reject outside it,
 * fail-closed, before any DB write.
 *
 * Codex revision of #13: ALWAYS lowercase the recipient email before the
 * User.email lookup. Postgres `=` is case-sensitive — a mixed-case
 * webhook payload (`User.email = "Foo@Bar.com"`) silently misses the
 * suppression update otherwise.
 *
 * The endpoint returns 200 quickly even for unknown event types or
 * missing User rows, so Resend doesn't retry on benign cases. 401 only
 * for signature failures.
 */
import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { normaliseEmail } from "@/lib/email/outbox";

/** Resend webhook payload (the subset we use). */
interface ResendWebhookPayload {
  type: string; // e.g. "email.bounced" / "email.complained" / "email.delivered"
  created_at?: string;
  data?: {
    /** Resend's message id — matches EmailOutbox.providerMessageId. */
    email_id?: string;
    /** Single recipient or array of recipients. */
    to?: string | string[];
    /** Bounce / complaint sub-type, when present. */
    bounce?: { type?: string; message?: string };
    /** Some payloads include `from` for symmetry. */
    from?: string;
  };
}

/** Svix's documented replay-protection tolerance: 5 minutes either side. */
const SVIX_TIMESTAMP_TOLERANCE_SEC = 5 * 60;

/**
 * Validate that a `svix-timestamp` header is within the tolerance window of
 * "now" (fails closed — a missing/non-numeric header is never fresh). This
 * is the freshness half of replay protection; `verifySvixSignature` below
 * only proves the timestamp wasn't tampered with, not that it's recent.
 */
function isSvixTimestampFresh(
  timestampHeader: string,
  toleranceSec = SVIX_TIMESTAMP_TOLERANCE_SEC,
): boolean {
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts)) return false;
  const nowSec = Date.now() / 1000;
  return Math.abs(nowSec - ts) <= toleranceSec;
}

/**
 * Verify a Svix-style signature header. Accepts the multi-version format
 * `v1,<sig> v1,<sig2>` and returns true if any version matches. Constant-time
 * comparison via `crypto.timingSafeEqual`.
 */
function verifySvixSignature(opts: {
  secret: string;
  id: string;
  timestamp: string;
  body: string;
  signatureHeader: string;
}): boolean {
  // Svix secrets are prefixed `whsec_` and base64-encoded; if a raw secret
  // is provided we use it as-is. The HMAC is over UTF-8 bytes of
  // "<id>.<ts>.<body>".
  const secret = opts.secret.startsWith("whsec_")
    ? Buffer.from(opts.secret.slice("whsec_".length), "base64")
    : Buffer.from(opts.secret, "utf-8");

  const signedPayload = `${opts.id}.${opts.timestamp}.${opts.body}`;
  const expected = createHmac("sha256", secret)
    .update(signedPayload)
    .digest("base64");

  // signatureHeader may contain space-separated `v1,<sig>` pairs.
  const candidates = opts.signatureHeader
    .split(" ")
    .map((p) => p.trim())
    .filter((p) => p.startsWith("v1,"))
    .map((p) => p.slice("v1,".length));

  if (candidates.length === 0) return false;

  const expectedBuf = Buffer.from(expected, "base64");
  for (const cand of candidates) {
    let candBuf: Buffer;
    try {
      candBuf = Buffer.from(cand, "base64");
    } catch {
      continue;
    }
    if (candBuf.length !== expectedBuf.length) continue;
    if (timingSafeEqual(candBuf, expectedBuf)) return true;
  }
  return false;
}

/** Extract the lowercased recipient email from the payload. */
function extractRecipient(payload: ResendWebhookPayload): string | null {
  const raw = payload.data?.to;
  if (!raw) return null;
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (!first) return null;
  return normaliseEmail(first);
}

export async function POST(req: NextRequest): Promise<Response> {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) {
    // Misconfigured server — refuse to process. Surface to admin.
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_RESEND_WEBHOOK,
      code: ALERT_CODES.ROUTE_UNHANDLED_ERROR,
      message: "RESEND_WEBHOOK_SECRET not set — refusing to process webhook",
    });
    return NextResponse.json(
      { error: "Webhook not configured" },
      { status: 500 },
    );
  }

  // Read the RAW body for signature verification. Reading json() first
  // and re-stringifying does NOT round-trip byte-perfectly (key order,
  // whitespace) and breaks the HMAC.
  const rawBody = await req.text();
  const svixId = req.headers.get("svix-id");
  const svixTimestamp = req.headers.get("svix-timestamp");
  const svixSignature = req.headers.get("svix-signature");

  if (!svixId || !svixTimestamp || !svixSignature) {
    return NextResponse.json(
      { error: "Missing signature headers" },
      { status: 401 },
    );
  }

  // Fail closed on a stale (or future, clock-skew-abused) timestamp BEFORE
  // spending an HMAC computation on it — a valid signature over an old
  // payload is exactly what a replayed request looks like.
  if (!isSvixTimestampFresh(svixTimestamp)) {
    return NextResponse.json(
      { error: "Timestamp outside tolerance window" },
      { status: 401 },
    );
  }

  const valid = verifySvixSignature({
    secret,
    id: svixId,
    timestamp: svixTimestamp,
    body: rawBody,
    signatureHeader: svixSignature,
  });
  if (!valid) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let payload: ResendWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as ResendWebhookPayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const type = payload.type;
  const recipient = extractRecipient(payload);
  const providerMessageId = payload.data?.email_id ?? null;

  try {
    switch (type) {
      case "email.bounced":
        await handleBounce(recipient, providerMessageId);
        break;
      case "email.complained":
        await handleComplaint(recipient, providerMessageId);
        break;
      case "email.delivered":
        // Optional: leave outbox row as SENT (already set). No-op.
        break;
      default:
        // Unknown event type — Resend may add new ones. Ack with 200 so
        // they don't retry, but don't take any action.
        break;
    }
    return NextResponse.json({ received: true }, { status: 200 });
  } catch (err) {
    // A handler failure must NOT cause Resend to retry indefinitely.
    // Record the alert and ack with 200; the bounce/complaint will
    // simply not be reflected — admin will see the alert.
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_RESEND_WEBHOOK,
      code: ALERT_CODES.ROUTE_UNHANDLED_ERROR,
      message: err instanceof Error ? err.message : String(err),
      error: err,
      context: { type, providerMessageId },
    });
    return NextResponse.json({ received: true }, { status: 200 });
  }
}

async function handleBounce(
  recipient: string | null,
  providerMessageId: string | null,
): Promise<void> {
  if (recipient) {
    // updateMany with where: { email } returns 0 affected if the user
    // doesn't exist — no exception. Safe for orphan addresses.
    await prisma.user.updateMany({
      where: { email: recipient },
      data: {
        emailDeliveryStatus: "bounced",
        emailDeliveryUpdatedAt: new Date(),
      },
    });
  }

  if (providerMessageId) {
    // Flip the matching outbox row to FAILED so admins can see which
    // send bounced. Best-effort — no row is fine (Resend may emit a
    // bounce for a message we didn't send through the outbox, e.g.
    // verification email).
    await prisma.emailOutbox.updateMany({
      where: { providerMessageId },
      data: {
        status: "FAILED",
        failedAt: new Date(),
        lastError: "bounced",
      },
    });
  }
}

async function handleComplaint(
  recipient: string | null,
  providerMessageId: string | null,
): Promise<void> {
  if (recipient) {
    await prisma.user.updateMany({
      where: { email: recipient },
      data: {
        emailDeliveryStatus: "complained",
        emailDeliveryUpdatedAt: new Date(),
      },
    });
  }

  if (providerMessageId) {
    // A complaint is a soft signal but we still mark the outbox row
    // FAILED — re-sending to a complainer risks more complaints.
    await prisma.emailOutbox.updateMany({
      where: { providerMessageId },
      data: {
        status: "FAILED",
        failedAt: new Date(),
        lastError: "complained",
      },
    });
  }
}
