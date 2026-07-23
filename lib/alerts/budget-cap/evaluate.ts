/**
 * Budget-cap spend alerts — pure threshold evaluation (no DB, no payout
 * engine). Mirrors lib/alerts/campaign-trends/evaluate.ts's shape: a pure
 * snapshot-in / candidates-out function, persisted by the SAME
 * lib/alerts/campaign-trends/persist.ts (planWrites/executeTrendWritePlan) —
 * this module only ever reuses that dedupe mechanism, it never re-implements
 * it.
 *
 * Rule (v1): a campaign with an optional `budgetCap` fires BUDGET_CAP_80 once
 * the current cycle's spend reaches 80% of the cap, and ALSO fires
 * BUDGET_CAP_100 once spend reaches 100%+. Both are PLANNING alerts only —
 * nothing here blocks posting or payouts; the cap is never enforced anywhere.
 * Guards, mirroring evaluateCampaignTrends's UNDER_DELIVERY guards:
 *   - budgetCap null/<=0/non-finite (no cap set) never fires.
 *   - cycleSpend negative/non-finite never fires (can't evaluate a % of it).
 *   - archivedAt !== null never fires.
 *
 * `period` on each candidate is the CALLER-supplied `cycleKey` (e.g. the
 * current UTC calendar month, "2026-07") rather than a fixed catalog value —
 * this is the per-cycle dedupe axis: the (campaignId, alertType, period)
 * composite-unique constraint means a NEW cycle key always gets a fresh row,
 * so the alert fires again next cycle regardless of the old row's
 * cooldownUntil. Within the SAME cycle, repeated evaluations hit the SAME row
 * and are deduped by planWrites's cooldownUntil check.
 */
import type { CandidateCampaignAlert } from "@/lib/alerts/campaign-trends/types";

export interface BudgetCapSnapshot {
  campaignId: string;
  campaignName: string;
  /** Campaign.budgetCap — null/undefined = no cap set, never fires. */
  budgetCap: number | null;
  /** The current pay-cycle's projected/accrued spend for this campaign. */
  cycleSpend: number;
  /** Dedupe axis — see module doc. Typically the current UTC month, "YYYY-MM". */
  cycleKey: string;
  archivedAt: Date | null;
}

/** cooldownDays only needs to outlast a single open cycle — see catalog.ts. */
const BUDGET_CAP_COOLDOWN_DAYS = 90;

const money = (n: number): string =>
  `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

function candidate(
  type: "BUDGET_CAP_80" | "BUDGET_CAP_100",
  s: BudgetCapSnapshot,
  pct: number,
): CandidateCampaignAlert {
  const cap = s.budgetCap as number;
  const pctRounded = Math.round(pct * 100);
  const title =
    type === "BUDGET_CAP_100"
      ? `${s.campaignName} has reached its budget cap`
      : `${s.campaignName} has spent ${pctRounded}% of its budget cap`;
  const message =
    type === "BUDGET_CAP_100"
      ? `This cycle's projected spend is ${money(s.cycleSpend)}, at or above the ${money(cap)} budget cap. Planning number only — posting and payouts continue unaffected.`
      : `This cycle's projected spend is ${money(s.cycleSpend)} of the ${money(cap)} budget cap. Planning number only — it never blocks posting or payouts.`;
  return {
    campaignId: s.campaignId,
    alertType: type,
    severity: type === "BUDGET_CAP_100" ? "WARN" : "INFO",
    period: s.cycleKey,
    title,
    message,
    context: {
      campaignName: s.campaignName,
      budgetCap: cap,
      cycleSpend: s.cycleSpend,
      pct: pctRounded,
    },
    cooldownDays: BUDGET_CAP_COOLDOWN_DAYS,
  };
}

/**
 * Evaluate one campaign's budget-cap snapshot. Returns every threshold that
 * has been crossed (today: BUDGET_CAP_80 and/or BUDGET_CAP_100 — both when
 * spend is at/above the cap).
 */
export function evaluateBudgetCapAlerts(
  snapshot: BudgetCapSnapshot,
): CandidateCampaignAlert[] {
  const { budgetCap, cycleSpend, archivedAt } = snapshot;

  if (archivedAt !== null) return [];
  if (
    budgetCap === null ||
    budgetCap === undefined ||
    !Number.isFinite(budgetCap) ||
    budgetCap <= 0
  ) {
    return [];
  }
  if (!Number.isFinite(cycleSpend) || cycleSpend < 0) return [];

  const pct = cycleSpend / budgetCap;
  if (pct < 0.8) return [];

  const out: CandidateCampaignAlert[] = [candidate("BUDGET_CAP_80", snapshot, pct)];
  if (pct >= 1.0) out.push(candidate("BUDGET_CAP_100", snapshot, pct));
  return out;
}
