/**
 * POST FOR ME → OUTSTAND CUTOVER — which stored connections went stale.
 *
 * WHY THIS EXISTS (2026-08-19)
 * ────────────────────────────
 * The Post for Me subscription lapsed, so we are migrating publishing to
 * Outstand. `NON_ADMIN_PROVIDER` (lib/providers/registry.ts) decides which
 * provider a NEW connection is created against; it is deliberately a
 * forward-looking switch, NOT a data migration. Existing `ConnectedAccount`
 * rows keep the provider stored on them, so the moment the switch flips to
 * `OUTSTAND` every account still stamped `POST_FOR_ME` is a connection that
 * cannot publish and has to be reconnected by its owner.
 *
 * This module is the ONE place that decision is made, so the shell banner,
 * the accounts page and the campaign detail cards can never disagree about
 * whether a given account is stale.
 *
 * NO SEPARATE FEATURE FLAG, ON PURPOSE
 * ────────────────────────────────────
 * The provider value alone is a sufficient and honest signal. Adding a second
 * flag would let the notice and the actual routing drift apart — a creator
 * could be told to reconnect while new connections still went to Post for Me,
 * or (worse) be told nothing while their connections had already stopped
 * working. One switch, one truth.
 *
 * INERT BEFORE THE CUTOVER
 * ────────────────────────
 * With `NON_ADMIN_PROVIDER` unset or `POST_FOR_ME` (today's production state)
 * {@link isProviderCutoverActive} is false, so every derived flag is false and
 * no notice renders anywhere. It arms itself when, and only when, the provider
 * flips.
 *
 * Read per call (never captured at module load) so a process restart or a test
 * that sets the env takes effect immediately — same contract as
 * lib/posting/maintenance.ts#isPostingPaused.
 */
import { resolveNonAdminProvider } from "@/lib/providers/registry";

/** The provider value stored on connections made before the cutover. */
const LEGACY_PROVIDER = "POST_FOR_ME";

/**
 * True once `NON_ADMIN_PROVIDER` routes new connections somewhere other than
 * Post for Me — i.e. once every stored `POST_FOR_ME` row is stale.
 *
 * Written as "not the legacy provider" rather than "=== OUTSTAND" so a future
 * third provider arms the notice too instead of silently leaving creators on
 * a dead connection.
 */
export function isProviderCutoverActive(): boolean {
  return resolveNonAdminProvider() !== LEGACY_PROVIDER;
}

/**
 * True when this one account has to be reconnected because of the provider
 * cutover — it is stored against the old provider while new connections go
 * elsewhere.
 *
 * Deliberately per-account state, not a global flag: a creator who has already
 * reconnected has a row stamped with the NEW provider and stops seeing the
 * notice, and a creator with nothing stale never sees it at all.
 *
 * `cutoverActive` is injectable so a caller mapping a list of accounts reads
 * the env once instead of once per row (and so tests can pin it).
 */
export function accountNeedsProviderReconnect(
  provider: string | null | undefined,
  cutoverActive: boolean = isProviderCutoverActive(),
): boolean {
  return cutoverActive && provider === LEGACY_PROVIDER;
}
