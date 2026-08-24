/**
 * "N campaigns hidden" — the cross-org disclosure above the dashboard stat row.
 *
 * WHY IT IS ITS OWN COMPONENT. Under a read-only "View as" session the tenant
 * guard legitimately withholds campaigns owned by ANOTHER organisation, so an
 * impersonated Earnings tile is genuinely smaller than the creator's own: the
 * owner met it as $7,805 becoming $850 between two tabs (2026-08-24). Some of
 * that gap is the guard working correctly.
 *
 * What is NOT acceptable is presenting the smaller figure as the whole truth.
 * It is the number a human reads before approving a payout, so the shortfall is
 * stated rather than silently subtracted. Money-adjacent honesty affordances
 * get their own tested unit instead of living as an inline conditional inside a
 * 1100-line page that cannot be rendered outside auth.
 *
 * Renders NOTHING when nothing is hidden — a normal self-session sees all of
 * its own campaigns, so `count` is 0 and no reassurance is needed.
 */
export function HiddenCampaignDisclosure({ count }: { count: number }) {
  if (!Number.isFinite(count) || count <= 0) return null;

  const one = count === 1;
  return (
    <p
      role="note"
      data-testid="hidden-campaign-disclosure"
      className="border-b border-[var(--glass-border)] px-4 py-2 text-xs text-themed-muted"
    >
      {`Showing this creator's own and your organisation's campaigns only. ${count} ${
        one ? "campaign" : "campaigns"
      } owned by another organisation ${
        one ? "is" : "are"
      } excluded from these totals.`}
    </p>
  );
}
