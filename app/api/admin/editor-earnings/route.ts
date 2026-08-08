/**
 * ADMIN-ONLY editor payout wiring (owner decision 2026-08-03: "build the
 * payout wiring — do not leave sendEditorPayout as an uncalled library").
 *
 *   GET  /api/admin/editor-earnings — list RECORDED (unpaid) EditorEarning
 *        rows, plus whether EDITOR_PAYOUT_ENABLED is on right now.
 *   POST /api/admin/editor-earnings — pay ONE earning via lib/editor/payout.ts.
 *
 * ═══ THIS DOES NOT INTRODUCE A NEW GATE — IT CALLS THE EXISTING ONE ════════
 * `sendEditorPayout` (lib/editor/payout.ts) already fails closed on
 * `EDITOR_PAYOUT_ENABLED` (lib/editor/payout-flag.ts, default OFF) as its
 * FIRST gate, before any row is even read. This route adds no flag of its
 * own and no second copy of that check — doing so would risk drifting from
 * the real gate. Turning `EDITOR_PAYOUT_ENABLED` off IS the kill switch: it
 * fails closed, is read fresh on every call (no cache, no restart needed),
 * and this route inherits that by calling straight through.
 *
 * ═══ NO DESTINATION IS STORED ═══════════════════════════════════════════
 * There is deliberately no `editorPayoutEmail` column anywhere yet — see the
 * docblock on `EditorPayoutDestination` in lib/editor/payout.ts: WHERE an
 * editor's payout details (and the W-9 / tax-residency data entangled with
 * the unresolved 1099 question, spec Q13) live is an owner+counsel decision,
 * not one to guess at here. So the admin supplies rail/email/name AT SEND
 * TIME, exactly as `sendEditorPayout`'s signature already expects, and
 * nothing is persisted beyond what `sendEditorPayout` itself writes on the
 * EditorEarning row (payoutProviderId/payoutRail/paidAt).
 *
 * ⛔ NEVER touches EscrowAccount/EscrowLedgerEntry/PAYMENT_MODE — see the
 * module docblock on lib/editor/payout.ts for why paying an editor out of
 * Ripple's own revenue is a different thing from the CA escrow exposure.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { isEditorPayoutEnabled } from "@/lib/editor/payout-flag";
import { sendEditorPayout, type EditorPayoutRail } from "@/lib/editor/payout";
import {
  summariseTrialSubsidy,
  type TrialSubsidySummary,
} from "@/lib/editor/trial-subsidy";

export interface AdminEditorEarningRow {
  id: string;
  editorUserId: string;
  amountCents: number;
  currency: string;
  status: string;
  createdAt: string;
  editor: { name: string | null; email: string };
}

async function getHandler() {
  const { error } = await requireAdmin();
  if (error) return error;

  const [rows, trialSubsidy] = await Promise.all([
    prisma.editorEarning.findMany({
      where: { status: "RECORDED" },
      orderBy: { createdAt: "asc" },
      take: 200,
      select: {
        id: true,
        editorUserId: true,
        amountCents: true,
        currency: true,
        status: true,
        createdAt: true,
        editor: { select: { name: true, email: true } },
      },
    }),
    // ═══ WHAT THE FREE TRIAL COST. ═════════════════════════════════════════
    // Owner, 2026-08-08: posting and warm-up are covered by the partnership,
    // "auto-editing is not. I'm going to have to subsidize that." Until this,
    // an EditorEarning accrued by a trialing creator was indistinguishable
    // from one accrued by a paying customer, and "what did the free trial cost
    // me last month?" had no answer short of a SQL prompt.
    //
    // ⚠️ IT DELIBERATELY DOES **NOT** SHARE THIS ROUTE'S `status: RECORDED`
    // FILTER. That list is "unpaid, awaiting a send"; the subsidy is "money
    // Ripple owes or has already parted with", which must keep counting a row
    // the moment payouts are ever switched on and it flips to PAID. Two
    // different questions, and folding them onto one filter would make the
    // subsidy total silently fall as earnings got paid.
    summariseTrialSubsidy(),
  ]);
  // Named rather than inferred so a change to the summary's SHAPE fails HERE,
  // in the route that serialises it, and not silently in the admin UI that
  // renders it. (A route module must export only handlers, so the type is
  // re-declared on the client side — see AdminEditorsTab's TrialSubsidyDto.)
  const subsidy: TrialSubsidySummary = trialSubsidy;

  const earnings: AdminEditorEarningRow[] = rows.map((r) => ({
    id: r.id,
    editorUserId: r.editorUserId,
    amountCents: r.amountCents,
    currency: r.currency,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    editor: r.editor,
  }));

  return NextResponse.json({
    earnings,
    // So the admin UI can explain a guaranteed-refusal send BEFORE the admin
    // fills out a form for it, rather than only after a POST 403s.
    payoutsEnabled: isEditorPayoutEnabled(),
    trialSubsidy: subsidy,
  });
}

const payRailSchema = z.object({
  earningId: z.string().min(1).max(255),
  rail: z.enum(["WISE", "PAYPAL"]),
  email: z.string().trim().email(),
  name: z.string().trim().min(1).max(255),
});

async function postHandler(req: Request) {
  const { error } = await requireAdmin();
  if (error) return error;

  const parsed = payRailSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "earningId, rail, email, and name are required" },
      { status: 400 },
    );
  }

  const { earningId, rail, email, name } = parsed.data;
  const result = await sendEditorPayout(earningId, {
    rail: rail as EditorPayoutRail,
    email,
    name,
  });

  if (!result.ok) {
    // PAYOUTS_DISABLED is the expected, everyday outcome while the owner's
    // flag stays off — not a server error, so it is not a 500.
    const status = result.refusal === "PAYOUTS_DISABLED" ? 403 : 409;
    return NextResponse.json({ error: result.error, refusal: result.refusal }, { status });
  }

  return NextResponse.json(result);
}

export const GET = withJsonErrorBoundary("admin/editor-earnings GET", getHandler);
export const POST = withJsonErrorBoundary("admin/editor-earnings POST", postHandler);
