/**
 * ⛳ TARGETS MUST MATCH THE RAIL THE POST IS STAMPED FOR.
 *
 * Both post doors resolve `accountIds` by OWNERSHIP ONLY. Nothing checked those
 * accounts against `premiumRail`, so a post stamped for the partner (boosted)
 * rail could carry the creator's own OAuth API accounts as its targets — and
 * the reverse. It is inert today only because three unrelated stops happen to
 * hold (the charge keys off the resolved destination, a charged row always
 * carries `publishHandoff` and the worker refuses it, and the premium rail is
 * unavailable in every environment). The day the handoff Sheet env vars are
 * set, all three stop protecting anyone: the post would charge 0.5 credits per
 * platform and write a Sheet row naming handles the partner cannot post to.
 * Paid and undeliverable.
 *
 * ⚠️ THE PREDICATE IS NOT RE-STATED HERE. The rail question has exactly one SQL
 * answer — `sameRailWhere` in ./rails — and the doors ask it with
 * `sameRailWhere(!premiumRail)`: a boosted-stamped post takes the token-less
 * partner handles, a normal-stamped post takes the API accounts. This file owns
 * only the REFUSAL, so the two doors cannot word it differently.
 *
 * ⛔ MIXED SELECTIONS REFUSE THE WHOLE REQUEST. Dropping the off-rail half
 * would publish to fewer places than the creator chose, silently — a worse bug
 * than the one being closed. The message names the offending accounts so the
 * creator can fix the selection instead of guessing.
 */

export const RAIL_MISMATCH_CODE = "ACCOUNT_RAIL_MISMATCH";

export interface RailMismatchAccount {
  id: string;
  platform?: string | null;
  username?: string | null;
}

function name(account: RailMismatchAccount): string {
  const handle = account.username ? `@${account.username}` : account.id;
  return account.platform ? `${account.platform} ${handle}` : handle;
}

/** The 400 body for a target selection that is off the post's rail. */
export function railMismatchRefusal(
  premiumRail: boolean,
  offRail: readonly RailMismatchAccount[],
): { error: string; code: typeof RAIL_MISMATCH_CODE } {
  const who = offRail.map(name).join(", ");
  const is = offRail.length === 1 ? "is" : "are";
  return {
    code: RAIL_MISMATCH_CODE,
    error: premiumRail
      ? `This post is on the boosted rail, which the partner posts by hand from ` +
        `their own devices, but ${who} ${is} your own connected account${offRail.length === 1 ? "" : "s"}. ` +
        `Select the boosted handles for this campaign, or turn the real-device toggle off to use non-phone posting.`
      : `This post is on the normal API rail, but ${who} ${is} a boosted handle ` +
        `that only the partner can post to. Select your own connected accounts, ` +
        `or turn the real-device toggle on for this boosted campaign.`,
  };
}
