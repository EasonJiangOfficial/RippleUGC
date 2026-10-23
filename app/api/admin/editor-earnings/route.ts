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
import { routeHandler } from "@/lib/api/json-boundary";
import { isEditorPayoutEnabled } from "@/lib/editor/payout-flag";
import {
  reinstateFailedEditorEarning,
  sendEditorPayout,
  type EditorPayoutRail,
} from "@/lib/editor/payout";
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
  creatorName: string | null;
}

async function getHandler() {
  const { error } = await requireAdmin("page:editors");
  if (error) return error;

  const [rows, trialSubsidy] = await Promise.all([
    prisma.editorEarning.findMany({
      // ═══ D-3 — `FAILED` IS LISTED HERE, AND THAT IS THE WHOLE FIX ═════════
      // A definitively-rejected send (bad PayPal address, unsupported Wise
      // corridor) marks the row FAILED. This list used to filter `RECORDED`
      // only, so the row vanished from the ONE surface whose job is to notice
      // it — while `getEditorWithdrawalSummary` also sums `RECORDED`, so it
      // vanished from the editor's balance at the same moment. Money owed, and
      // nobody able to see it; recovery meant raw SQL against production.
      //
      // ⚠️ LISTED, NOT SILENTLY RE-SENT. A FAILED row is still refused by
      // `sendEditorPayout` (`NOT_PAYABLE`) — a human decides, via PATCH below,
      // which is the deliberate act the payout module's comment asks for. The
      // `status` field already rides along on the DTO, so the surface can tell
      // the two apart without a second shape.
      //
      // PAID and FORFEITED stay OUT: neither needs an action.
      where: { status: { in: ["RECORDED", "FAILED"] } },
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
        request: { select: { creator: { select: { name: true } } } },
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
    creatorName: r.request.creator?.name?.trim() || null,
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
  // POST here means "send this editor money down a Wise/PayPal rail NOW", so
  // it takes the money action grant, not the page grant. GET (the earnings
  // table) and PATCH (reinstate a FAILED row — pure bookkeeping, contacts no
  // provider) stay on `page:editors`.
  const { error } = await requireAdmin("editors.payout");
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

/**
 * D-3 — RECOVER A `FAILED` EARNING. Moves no money; contacts no provider.
 *
 * Its own verb rather than a mode on POST: POST here means "send money to this
 * editor now", and folding a bookkeeping correction into the same handler
 * (behind an `action` discriminator) would put the two on one code path where a
 * malformed body could pick the wrong one. They are different intents with
 * different blast radii, so they get different methods.
 *
 * The refusals map like POST's: everything is a 409 conflict about the row's
 * state, except a row that simply is not there.
 */
const reinstateSchema = z.object({
  earningId: z.string().min(1).max(255),
});

async function patchHandler(req: Request) {
  const { error } = await requireAdmin("page:editors");
  if (error) return error;

  const parsed = reinstateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "earningId is required" }, { status: 400 });
  }

  const result = await reinstateFailedEditorEarning(parsed.data.earningId);
  if (!result.ok) {
    const status = result.refusal === "EARNING_NOT_FOUND" ? 404 : 409;
    return NextResponse.json(
      { error: result.error, refusal: result.refusal },
      { status },
    );
  }

  return NextResponse.json(result);
}

export const GET = routeHandler("admin/editor-earnings GET", getHandler);
export const POST = routeHandler("admin/editor-earnings POST", postHandler);
export const PATCH = routeHandler("admin/editor-earnings PATCH", patchHandler);
