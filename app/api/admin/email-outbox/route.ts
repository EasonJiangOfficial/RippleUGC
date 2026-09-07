/**
 * /api/admin/email-outbox — THE ADMIN RECONCILIATION PATH FOR UNKNOWN ROWS.
 *
 * lib/email/outbox.ts has always ENDED its ambiguous branch with a promise:
 * "A human resolves UNKNOWN rows via the admin reconciliation path." The first
 * half of that contract was real — an ambiguous provider result never falls
 * through to SES, because the provider may have accepted before the timeout and
 * a fallback would double-send. The second half had no implementation anywhere:
 *
 *   · `drainOutbox` selects PENDING and stale-SENDING only, so an UNKNOWN row
 *     is never re-picked. It was as terminal as FAILED.
 *   · Nothing under `app/` READ `EmailOutbox` at all — the Resend bounce webhook
 *     only writes. There was no route, no page and no script that could name the
 *     recipient or the subject of the row the WARN had just told an admin about.
 *
 * So the alert said "manual reconciliation required" and there was nowhere to do
 * it. When the stranded row is `editor-withdrawal-settled:…`, the message nobody
 * could resolve is about money.
 *
 * GET  — list the rows awaiting a human, newest first. Recipient, subject,
 *        messageKey, the provider error and the full attempt trail, which is
 *        what an admin needs to go and look in the provider's own dashboard.
 * POST — record the answer they found there, and ONLY those two answers:
 *        · `delivered` — the provider DID accept it. Terminal SENT; nothing is
 *          ever re-sent, which is the whole point of not falling through.
 *        · `resend`    — the provider did NOT have it. Back to PENDING so the
 *          ordinary drain picks it up on its next tick, through the ordinary
 *          claim, with no special-cased send path here.
 *
 * ⚠️ THE ADMIN IS THE IDEMPOTENCY KEY, SO THE WRITE IS CONDITIONAL. Two admins
 * looking at the same WARN is the ordinary case, and `resend` on a row someone
 * already marked `delivered` is exactly the double-send the ambiguous branch
 * exists to prevent. Every write is an `updateMany` keyed on `status: "UNKNOWN"`,
 * so the second one changes 0 rows and is told so (409) rather than winning.
 *
 * No provider call is made here. This route only moves a row between states the
 * drain already understands — the send stays in the worker, where the atomic
 * claim lives.
 *
 * Auth: requireAdmin("page:system-health") — the ops surface. Deliberately not a
 * money grant: this reconciles DELIVERY, it never moves an amount.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
/** An operator is acting on what they see; a cached list is a wrong list. */
export const dynamic = "force-dynamic";

/** Rows a human has to answer for. Bounded — this list is a queue, not a log. */
const MAX_ROWS = 200;

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin("page:system-health");
  if (error) return error;

  // UNKNOWN is the default because it is the only status with no automatic
  // resolution; FAILED is offered for the ordinary "why did this bounce" lookup.
  const status = req.nextUrl.searchParams.get("status") ?? "UNKNOWN";
  if (status !== "UNKNOWN" && status !== "FAILED") {
    return NextResponse.json(
      { ok: false, error: "status must be UNKNOWN or FAILED" },
      { status: 400 },
    );
  }

  const rows = await prisma.emailOutbox.findMany({
    where: { status },
    orderBy: { createdAt: "desc" },
    take: MAX_ROWS,
    // htmlBody is deliberately NOT selected: the list exists to identify a row,
    // and the bodies carry payout amounts and reset links.
    select: {
      id: true,
      messageKey: true,
      to: true,
      subject: true,
      status: true,
      provider: true,
      providerMessageId: true,
      attempts: true,
      lastError: true,
      createdAt: true,
    },
  });

  const total = await prisma.emailOutbox.count({ where: { status } });
  return NextResponse.json({ ok: true, status, rows, total, truncated: total > rows.length });
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireAdmin("page:system-health");
  if (error) return error;

  let body: { id?: unknown; action?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }
  const id = typeof body.id === "string" ? body.id : "";
  const action = body.action;
  if (!id || (action !== "delivered" && action !== "resend")) {
    return NextResponse.json(
      { ok: false, error: 'body must be { id: string, action: "delivered" | "resend" }' },
      { status: 400 },
    );
  }

  const note = `reconciled-by-admin:${action}:${userId ?? "unknown"}:${new Date().toISOString()}`;

  const updated = await prisma.emailOutbox.updateMany({
    // ⛳ `status: "UNKNOWN"` is the guard, not a filter. It is what makes a
    // second admin's click a no-op instead of a second delivery.
    where: { id, status: "UNKNOWN" },
    data:
      action === "delivered"
        ? { status: "SENT", sentAt: new Date(), lastError: note }
        : // Straight back into the ordinary queue. `provider`/`providerMessageId`
          // are cleared because the ambiguous attempt produced neither, and a
          // stale one would mis-correlate the bounce webhook.
          { status: "PENDING", provider: null, providerMessageId: null, lastError: note },
  });

  if (updated.count === 0) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "That row is no longer UNKNOWN — someone else reconciled it, or it was never awaiting a human.",
      },
      { status: 409 },
    );
  }

  console.warn(`[email-outbox] ${note} id=${id}`);
  return NextResponse.json({ ok: true, id, action });
}
