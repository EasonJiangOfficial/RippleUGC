/**
 * `GET /api/posts/premium-rail` — MAY THIS CREATOR CHOOSE THE PREMIUM RAIL?
 *
 * The composer and the planner slideout both ask this before rendering the
 * per-post rail control. It answers with the gate, never with a decision: the
 * hide/disable rule is `evaluatePremiumRailOffer` (lib/plan/premium-rail.ts),
 * which both surfaces share, so the two cannot drift.
 *
 * ═══ WHY IT IS NOT PART OF `GET /api/credits/balance` ══════════════════════
 * That endpoint answers "how many credits do I hold", and it deliberately
 * carries NO deployment state. The premium-rail decision needs one thing it
 * cannot supply — whether the handoff Sheet is configured — and folding a
 * per-deployment capability flag into the balance surface would put an env
 * probe behind a name that reads like a wallet read. It also belongs to posting,
 * which is what this route tree is.
 *
 * ═══ WHY A ROUTE AT ALL, RATHER THAN PROPS FROM A SERVER COMPONENT ═════════
 * Both consumers are long-lived CLIENT components (`NewVideoComposer`,
 * `PlannerSlideout`) mounted inside pages that already hydrate from client
 * fetches. A server-rendered prop would be resolved once at page load and go
 * stale across a top-up, a freeze, or a plan change made in another tab —
 * precisely the states this gate exists to reflect.
 *
 * READ-ONLY. Creates nothing: `getCreditBalance` returns a zero-balance VIEW
 * rather than provisioning a `CreditAccount`, so opening a composer can never
 * materialise a billing row.
 *
 * ⚠️ THE PLAN IS THE **EFFECTIVE** PLAN — `requireCreatorWithPlan` resolves it.
 * A lapsed trial still STORES `MAX`; gating on the column would offer a paid
 * partner rail to someone the product treats as FREE.
 */
import { NextResponse } from "next/server";

import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { resolvePremiumRailGate } from "@/lib/plan/premium-rail-gate";
import type { PremiumRailGate } from "@/lib/plan/premium-rail";

export async function GET(): Promise<NextResponse> {
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  // `creditMetered` comes from the session helper, which knows about the free
  // trial; the tier alone does not (a trialing creator resolves to MAX).
  const gate = await resolvePremiumRailGate(userId, plan, creditMetered);
  return NextResponse.json(gate satisfies PremiumRailGate);
}
