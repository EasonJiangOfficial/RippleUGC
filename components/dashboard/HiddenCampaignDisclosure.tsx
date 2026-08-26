/**
 * The "what this page is NOT showing you" line above the dashboard stat row.
 *
 * WHY IT IS ITS OWN COMPONENT. Under a read-only "View as" session the tenant
 * guard legitimately withholds rows, so an impersonated Earnings tile is
 * genuinely smaller than the creator's own: the owner met it as $7,805 becoming
 * $850 between two tabs (2026-08-24). Some of that gap is the guard working
 * correctly.
 *
 * What is NOT acceptable is presenting the smaller figure as the whole truth.
 * It is the number a human reads before approving a payout, so the shortfall is
 * stated rather than silently subtracted. Money-adjacent honesty affordances
 * get their own tested unit instead of living as an inline conditional inside a
 * 1100-line page that cannot be rendered outside auth.
 *
 * ── THE TWO SCOPES SAY DIFFERENT THINGS (owner, 2026-08-24) ─────────────────
 * *"For BrandView they can only see the brand metrics of the creator but for a
 * community they should be able to see everything"*.
 *
 * COMMUNITY (`admitsPersonal === true`): everything of the creator's is shown
 * except another organisation's campaigns, so the only shortfall worth stating
 * is that count — and at 0 there is nothing to say.
 *
 * BRAND (`admitsPersonal === false`): every tile is narrowed to THIS brand's
 * campaigns. The creator's campaignless posts and personal campaigns are
 * withheld too, and `count` cannot see the campaignless ones at all — they
 * belong to no campaign, so nothing counts them. A brand session therefore
 * discloses UNCONDITIONALLY: a count of 0 there means "no whole campaign was
 * withheld", never "you are seeing everything". A tile reading "Videos" while
 * meaning "videos in your campaigns" is the same lie by omission as the $850.
 *
 * `admitsPersonal === undefined` is a normal self-session — no scope, and with
 * `count` 0 nothing renders.
 */
export function HiddenCampaignDisclosure({
  count,
  admitsPersonal,
}: {
  count: number;
  /** The bound org's campaignless answer; undefined off-impersonation. */
  admitsPersonal?: boolean;
}) {
  const hidden = Number.isFinite(count) && count > 0 ? count : 0;

  if (admitsPersonal === false) {
    const one = hidden === 1;
    const other =
      hidden > 0
        ? ` ${hidden} UGC Deal${one ? "" : "s"} owned by another organisation ${
            one ? "is" : "are"
          } excluded too.`
        : "";
    return (
      <Note>
        {`Every figure below counts only this creator's posts in your organisation's UGC Deals. Their personal posts and any work for other organisations are excluded.${other}`}
      </Note>
    );
  }

  if (hidden <= 0) return null;
  const one = hidden === 1;
  return (
    <Note>
      {`Showing this creator's own and your organisation's UGC Deals only. ${hidden} ${
        one ? "UGC Deal" : "UGC Deals"
      } owned by another organisation ${
        one ? "is" : "are"
      } excluded from these totals.`}
    </Note>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="note"
      data-testid="hidden-campaign-disclosure"
      className="border-b border-[var(--glass-border)] px-4 py-2 text-xs text-themed-muted"
    >
      {children}
    </p>
  );
}
