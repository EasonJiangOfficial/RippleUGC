/**
 * `/api/campaigns/[id]/boost` — THE ONLY WAY A CAMPAIGN BECOMES BOOSTED.
 *
 *   GET     what boosting this campaign costs, BEFORE the creator confirms
 *   POST    turn boosting ON  (charges BOOSTED_CAMPAIGN_CREDITS_PER_MONTH —
 *                             30 credits today — if beyond the inclusion)
 *   DELETE  turn boosting OFF (stops future charges; refunds nothing)
 *
 * ═══ WHY THIS ROUTE EXISTS ═════════════════════════════════════════════════
 * `Campaign.fulfilment` shipped on 2026-08-08 with a price, a counting
 * predicate, an entitlement table and an admin cost roll-up — and NOTHING in
 * the tree that could write BOOSTED. That was correct while there was no charge
 * (a boost granted without being billed is the leak the split exists to close),
 * and it is this route plus `lib/plan/boosted-campaign-billing.ts` that make it
 * safe to write. Read that module's header for the charge model, the idempotency
 * key and the short-balance rule; this file is a thin HTTP skin over it.
 *
 * ═══ THE PLAN IS THE **EFFECTIVE** PLAN ════════════════════════════════════
 * `requireCreatorWithPlan` resolves `effectivePlan(user)`. 135 of production's
 * 140 MAX rows are trial-created and a lapsed trial still STORES MAX — reading
 * the raw column here would hand the partner rail, at $25/month of real cost per
 * campaign, to every expired trial.
 *
 * ═══ STATUS CODES, AND WHY 402 IS NOT 403 ══════════════════════════════════
 * `402 Payment Required` means "buy credits and this works" — the client shows
 * the top-up upsell and the response carries the numbers it needs
 * (`requiredCredits` / `balanceCredits` / `shortfallCredits`). `403` means "no
 * amount of money changes this" (LITE has no premium rail; a joined replica is
 * not yours to boost). Mixing them sends a LITE creator to a checkout that
 * cannot unblock them — the same distinction `lib/editor/requests.ts` draws
 * between TRIAL_EDIT_LIMIT (403) and INSUFFICIENT_CREDITS (402).
 *
 * `503` is reserved for BILLING_UNAVAILABLE: the `fulfilment` / `boostedAt`
 * migrations are written and deliberately unapplied, so until an operator
 * deploys them this feature is off. Nothing is wrong with the request, nothing
 * was charged, and a retry after the deploy succeeds.
 *
 * ═══ FULFILMENT TRANSITIONS DETACH THE RIGHT ROWS (owner 2026-08-15) ═══════
 * The rail belongs to the campaign. NORMAL → BOOSTED detaches OAuth accounts
 * (they survive at account level). BOOSTED → NORMAL detaches token-less
 * partner rows only — a token-less row left attached looks linked and
 * silently produces nothing. Un-boost is refused while a stamped boosted
 * post is inside the 3-hour freeze.
 */
import { NextResponse } from "next/server";

import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { isCreditExempt } from "@/lib/credits/debit";
import { resolveActingUserId } from "@/lib/community";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import {
  boostCampaign,
  previewCampaignBoost,
  unboostCampaign,
  type BoostRefusalReason,
} from "@/lib/plan/boosted-campaign-billing";

type Params = { params: Promise<{ id: string }> };

/**
 * Refusal → HTTP status. A `Record` rather than a chain of ifs so a NEW refusal
 * reason is a compile error here instead of silently defaulting to 400 — which,
 * for a money path, would mean a payment problem rendering as a validation bug.
 */
const REFUSAL_STATUS: Record<BoostRefusalReason, number> = {
  PRICE_CHANGED: 409,
  NOT_FOUND: 404,
  PLAN_NOT_ELIGIBLE: 403,
  ARCHIVED: 409,
  INSUFFICIENT_CREDITS: 402,
  CREDITS_HALTED: 503,
  ACCOUNT_FROZEN: 403,
  BILLING_UNAVAILABLE: 503,
  // "No amount of money changes this right now" — same bucket as
  // PLAN_NOT_ELIGIBLE, not 402: a trial account cannot top up its way past
  // the cap, only upgrade past being trial-funded at all.
  TRIAL_BOOST_CAP: 403,
  // Same bucket, same reason: a PRO creator at their included three cannot buy
  // their way past it — only MAX lifts it. 403, never 402.
  PLAN_BOOST_CAP: 403,
  // ⛔ `PARTNER_CALL_REQUIRED: 403` WAS HERE, REMOVED 2026-08-31 with the
  // refusal itself (owner: *"that shoudlnt be a thing"*). Boosting is never
  // refused for a missing partner call.
};

/**
 * Which refusals are ENTITLEMENT refusals — "a bigger plan fixes this".
 *
 * THE DEAD END THIS CLOSES. Every boosted upsell in the product said "Upgrade
 * to Pro or Max" and none of them shipped a link. The SERVER half was the same
 * omission: this route answered `{ error, reason }` with no `upgradeRequired`
 * and no `nextHref`, so `planRefusalAction` (lib/plan/refusal-action.ts)
 * returned `null` for it — meaning even a correct `PlanRefusalNotice` would
 * have rendered with no button. Fixing only the components would have left
 * every refusal that arrives over the wire still unactionable.
 *
 * A `Record` over the same union as REFUSAL_STATUS, for the same reason: a new
 * refusal reason must be a COMPILE ERROR here, not a silent `false` that
 * quietly drops the way out again.
 *
 * ⚠️ ONLY the reasons a plan change actually resolves. `INSUFFICIENT_CREDITS`
 * is deliberately false — it is a 402, the client already shows the top-up
 * upsell built from `requiredCredits`/`shortfallCredits`, and selling a PLAN to
 * someone who needs CREDITS sends them to a checkout that cannot unblock them.
 * (`PARTNER_CALL_REQUIRED` used to be listed here too. The refusal was removed
 * 2026-08-31 — the call no longer blocks boosting at all.)
 */
const REFUSAL_IS_UPGRADEABLE: Record<BoostRefusalReason, boolean> = {
  PRICE_CHANGED: false,
  NOT_FOUND: false,
  PLAN_NOT_ELIGIBLE: true,
  ARCHIVED: false,
  INSUFFICIENT_CREDITS: false,
  CREDITS_HALTED: false,
  ACCOUNT_FROZEN: false,
  BILLING_UNAVAILABLE: false,
  TRIAL_BOOST_CAP: true,
  // The whole point of the refusal (owner, 2026-08-31: *"make them upgrade to
  // max"*). Without this the creator reads "you are at your limit" with
  // nothing to press.
  PLAN_BOOST_CAP: true,
};

export async function GET(_req: Request, { params }: Params) {
  const { userId, plan, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;

  // ⚠️ `!trialFunded`, NOT `creditMetered`, SINCE 2026-08-31. Everything the
  // boosted path does with this flag is the TRIAL CAP — the one included
  // campaign, the `TRIAL_BOOST_CAP` refusal, and skipping the balance read for
  // a ceiling no top-up can lift. `isCreditMeteredUser` answered "is this not a
  // trial?" only as a side effect of the trial being outside the credit system;
  // the owner put the trial back on credits (*"but still issue credits"*), so
  // it now says `true` for a trialing MAX. Passing it would hand every trial
  // MAX's full inclusion of three boosted campaigns, each with a real partner
  // cost. `trialFunded` asks the question this path actually means, and keeps
  // the boosted domain behaving exactly as it did before credits came back.
  const boostedNotTrial = !trialFunded;

  const { id } = await params;
  const preview = await previewCampaignBoost({ userId, plan, campaignId: id, creditMetered: boostedNotTrial });
  // A full admin is never debited (lib/credits/debit.ts check 0a): the price
  // stands (the POST's accepted maximum), the shortfall that disables Boost
  // does not, and `unlimited` tells the wizard to say "Included for admins".
  // Same rule as /api/campaigns/boost-quote.
  return NextResponse.json(
    // Under a leader's "View as" this is the viewer's own exemption, not the
    // viewed creator's: never paint it onto their screens (same rule as
    // /api/credits/balance).
    (await isCreditExempt(userId)) && !(await resolveActingUserId(userId)).impersonating
      ? { ...preview, shortfallCredits: 0, unlimited: true }
      : preview,
  );
}

export async function POST(req: Request, { params }: Params) {
  const { userId, plan, trialFunded, error } = await requireCreatorWithPlan();
  if (error) return error;

  // ⚠️ `!trialFunded`, NOT `creditMetered`, SINCE 2026-08-31. Everything the
  // boosted path does with this flag is the TRIAL CAP — the one included
  // campaign, the `TRIAL_BOOST_CAP` refusal, and skipping the balance read for
  // a ceiling no top-up can lift. `isCreditMeteredUser` answered "is this not a
  // trial?" only as a side effect of the trial being outside the credit system;
  // the owner put the trial back on credits (*"but still issue credits"*), so
  // it now says `true` for a trialing MAX. Passing it would hand every trial
  // MAX's full inclusion of three boosted campaigns, each with a real partner
  // cost. `trialFunded` asks the question this path actually means, and keeps
  // the boosted domain behaving exactly as it did before credits came back.
  const boostedNotTrial = !trialFunded;

  // Money-moving: turning boosting ON spends this creator's credits. An
  // admin acting as this creator must never be able to spend them.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { id } = await params;
  const raw = await req.text();
  let maxChargeCredits: number | undefined;
  if (raw.trim()) {
    try {
      const body = JSON.parse(raw);
      if (!Number.isFinite(body.maxChargeCredits) || body.maxChargeCredits < 0) throw new Error("invalid");
      maxChargeCredits = body.maxChargeCredits;
    } catch {
      return NextResponse.json({ error: "Invalid boost price confirmation." }, { status: 400 });
    }
  }
  const result = await boostCampaign({ userId, plan, campaignId: id, creditMetered: boostedNotTrial, ...(maxChargeCredits !== undefined ? { maxChargeCredits } : {}) });

  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.message,
        reason: result.reason,
        // Present only when a plan change is what unblocks it, so
        // `planRefusalAction` can hand the client a real button instead of null.
        ...(REFUSAL_IS_UPGRADEABLE[result.reason]
          ? { upgradeRequired: true as const }
          : {}),
        // Present only on a balance refusal, and that is what the client keys
        // its upsell off — never on the status code alone.
        ...(result.requiredCredits !== undefined
          ? {
              requiredCredits: result.requiredCredits,
              balanceCredits: result.balanceCredits,
              shortfallCredits: result.shortfallCredits,
            }
          : {}),
      },
      { status: REFUSAL_STATUS[result.reason] },
    );
  }

  return NextResponse.json(result);
}

/**
 * ⛔ BOOSTING IS ONE-WAY FOR A CREATOR (owner 2026-08-26) — EXCEPT ON A DEAL
 * THEIR PLAN NO LONGER COVERS (owner 2026-10-19).
 *
 * 2026-08-26, verbatim: *"and for the boosted campaigns you shouldnt be able
 * to revert it to normal"*. A FULL admin or a scoped admin holding
 * BOOSTED_CAMPAIGNS (lib/admin/capabilities.ts) can always switch a deal.
 *
 * ⛳ 2026-10-19, verbatim (to a creator whose Pro might lapse): *"naw it'll
 * just be there but u cant post more vids unless u switch it back to normal
 * campaign"*. So the CREATOR may switch a deal to normal posting themselves
 * when, and only when, Boosted posting on it is no longer covered by their
 * plan (`classifyBoostedDeals`). `unboostCampaign({ requireUncovered })`
 * re-checks that inside its own transaction, keeps the 3-hour freeze guard and
 * detaches only the partner-run accounts. A covered deal answers the same 403
 * as before.
 *
 * `unboostCampaign` is scoped by the OWNER's userId, never the caller's, so
 * the owner is resolved from the deal first.
 */
export async function DELETE(_req: Request, { params }: Params) {
  const { id } = await params;
  const { error } = await requireAdmin("boosted-accounts.unboost");
  if (error) {
    // 401 (no session at all) passes through unchanged.
    if (error.status !== 403) return error;
    return creatorSwitchToNormal(id);
  }

  // The deal's OWNER, not the admin doing the work.
  const owner = await prisma.campaign.findUnique({
    where: { id },
    select: { userId: true },
  });
  if (!owner) {
    return NextResponse.json({ error: "UGC Deal not found", reason: "NOT_FOUND" }, { status: 404 });
  }

  const result = await unboostCampaign({ userId: owner.userId, campaignId: id });
  return unboostResponse(result);
}

/** The creator's own switch to normal posting. Only on an uncovered deal. */
async function creatorSwitchToNormal(id: string): Promise<Response> {
  const { userId, error } = await requireCreatorWithPlan();
  if (error) return error;
  // A state change on the creator's deal: never under a leader's "View as".
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const result = await unboostCampaign({ userId, campaignId: id, requireUncovered: true });
  if (!result.ok && result.reason === "COVERED") {
    return NextResponse.json(
      {
        error:
          "Boosting cannot be switched back to normal for this UGC Deal. Contact the team if you need it changed.",
        reason: "ADMIN_ONLY",
      },
      { status: 403 },
    );
  }
  return unboostResponse(result);
}

function unboostResponse(result: Awaited<ReturnType<typeof unboostCampaign>>): Response {
  if (!result.ok) {
    if (result.reason === "FROZEN_POSTS") {
      return NextResponse.json(
        {
          error: result.message,
          reason: result.reason,
          frozenFrom: result.frozenFrom?.toISOString(),
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: result.message, reason: result.reason },
      { status: result.reason === "COVERED" ? 403 : REFUSAL_STATUS[result.reason ?? "NOT_FOUND"] },
    );
  }

  return NextResponse.json(result);
}
