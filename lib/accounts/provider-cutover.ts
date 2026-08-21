/**
 * AGGREGATOR CUTOVER — which stored connections are on a RETIRED provider.
 *
 * WHY THIS EXISTS (2026-08-19)
 * ────────────────────────────
 * `NON_ADMIN_PROVIDER` (lib/providers/registry.ts) decides which aggregator a
 * NEW connection is created against; it is deliberately a forward-looking
 * switch, NOT a data migration. Existing `ConnectedAccount` rows keep the
 * provider stored on them, so any account stamped with the OTHER aggregator is
 * a connection that cannot publish and has to be reconnected by its owner.
 *
 * This module is the ONE place that decision is made, so the shell banner,
 * the accounts page and the campaign detail cards can never disagree about
 * whether a given account is stale.
 *
 * SYMMETRIC, IN BOTH DIRECTIONS (2026-08-20)
 * ──────────────────────────────────────────
 * This used to hardcode `LEGACY_PROVIDER = "POST_FOR_ME"` and read "stale
 * means Post for Me while the switch points elsewhere". That was only ever
 * true for one leg of the trip. Production flipped the switch to Outstand and
 * then BACK to Post for Me, which left live rows on BOTH aggregators — and the
 * one-way predicate answered `false` for every row in that state, so nobody
 * was ever told to reconnect, in either direction.
 *
 * The honest rule has no legacy/new asymmetry in it: an account is stale when
 * it is stored against an aggregator (a placeholder-token provider, see
 * lib/providers/placeholder-token.ts) that is NOT the one new connections go
 * to right now. Flip the switch either way and the right rows light up.
 *
 * Direct-provider rows (META_DIRECT / TIKTOK_DIRECT / YOUTUBE_DIRECT) hold a
 * real platform token of their own and are never affected by this switch.
 *
 * NO SEPARATE FEATURE FLAG, ON PURPOSE
 * ────────────────────────────────────
 * The provider value alone is a sufficient and honest signal. Adding a second
 * flag would let the notice and the actual routing drift apart — a creator
 * could be told to reconnect while new connections still went to the provider
 * they are on, or (worse) be told nothing while their connections had already
 * stopped working. One switch, one truth.
 *
 * Read per call (never captured at module load) so a process restart or a test
 * that sets the env takes effect immediately — same contract as
 * lib/posting/maintenance.ts#isPostingPaused.
 */
import { resolveNonAdminProvider } from "@/lib/providers/registry";
import {
  PLACEHOLDER_TOKEN_PROVIDERS,
  holdsPlaceholderToken,
} from "@/lib/providers/placeholder-token";

/**
 * True when some aggregator OTHER than the active one exists, i.e. when a
 * stored row could be on a retired provider at all.
 *
 * Derived from the placeholder-token table rather than pinned to a named
 * provider, so it cannot go stale the way `!== "POST_FOR_ME"` did. With two
 * aggregators in the table this is true whichever way the switch points —
 * which is the correct answer, because rows on the other one exist in
 * production right now.
 *
 * It is a CHEAP pre-gate, not the decision: nothing renders off it alone.
 * ReconnectAccountsBanner still fetches the creator's own accounts and shows
 * the notice only for rows the server marked `needsProviderReconnect`, so a
 * creator with nothing stale sees nothing.
 */
export function isProviderCutoverActive(): boolean {
  const active = resolveNonAdminProvider();
  return PLACEHOLDER_TOKEN_PROVIDERS.some((p) => p !== active);
}

/**
 * True when this one account has to be reconnected because of the provider
 * cutover — it is stored against an aggregator that new connections no longer
 * go to.
 *
 * Deliberately per-account state, not a global flag: a creator who has already
 * reconnected has a row stamped with the ACTIVE provider and stops seeing the
 * notice, and a creator with nothing stale never sees it at all.
 *
 * `cutoverActive` is injectable so a caller mapping a list of accounts reads
 * the env once instead of once per row (and so tests can pin it).
 */
export function accountNeedsProviderReconnect(
  provider: string | null | undefined,
  cutoverActive: boolean = isProviderCutoverActive(),
): boolean {
  if (!cutoverActive) return false;
  return (
    holdsPlaceholderToken(provider ?? null) &&
    provider !== resolveNonAdminProvider()
  );
}
