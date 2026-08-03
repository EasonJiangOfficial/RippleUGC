/**
 * Pure helpers for the campaign-page Connect-account flow.
 *
 * These are extracted so the OAuth-completion UI logic stays unit-testable
 * without pulling in Next.js, React, or the BullMQ worker layer.
 *
 * Two responsibilities:
 *
 *   1. `resolvePlatformLabel` — map a raw platform string (whatever shows up
 *      in the postMessage / localStorage / focus-fallback signal) to a
 *      human-readable label for the success toast. Case-insensitive, trims
 *      whitespace, falls back to a generic "Account" label instead of
 *      mis-labelling an unknown platform as "TikTok" (prior bug: a ternary
 *      defaulted to "TikTok" for ANY non-matching string).
 *
 *   2. `isPfmManaged` — tells the post-connect polling loop whether to run
 *      the Post-For-Me-specific reconcile + scrape + cross-platform-match
 *      phases after the account row appears.
 */

import { sendOAuthBeacon } from "@/lib/oauth-telemetry";

/** Canonical lowercase keys for every platform the Connect button supports. */
// All four platforms are PFM-managed for USER + ADMIN: connect goes through
// PFM's hosted OAuth and the post-connect reconcile + feed-scrape + matching
// phases all apply. YouTube used to be listed as non-PFM (a leftover from
// when every YouTube connect was direct Google OAuth) which made the
// campaign page skip the feed-scrape poll after a YouTube connect — the
// account appeared but the page never waited for its history to land. Only
// REVIEWER accounts still take the direct flows, and for them the extra
// phases are cheap no-ops bounded by the poll's attempt caps.
export const PFM_MANAGED_PLATFORMS = [
  "instagram",
  "tiktok",
  "youtube",
  "facebook",
] as const;
export const NON_PFM_PLATFORMS = [] as const;
export const SUPPORTED_PLATFORMS = [
  ...PFM_MANAGED_PLATFORMS,
  ...NON_PFM_PLATFORMS,
] as const;

export type SupportedPlatform = (typeof SUPPORTED_PLATFORMS)[number];

/**
 * Map from canonical lowercase platform key → user-facing display label.
 * Kept as a plain object so it's trivially extendable when we add a new
 * platform (e.g., "linkedin" → "LinkedIn").
 */
export const PLATFORM_LABELS: Readonly<Record<SupportedPlatform, string>> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  facebook: "Facebook",
  youtube: "YouTube",
};

/** Generic label used when the incoming platform string is unrecognised. */
export const GENERIC_PLATFORM_LABEL = "Account";

/**
 * Normalise a raw platform string to a lowercase canonical key.
 *
 * Tolerates whitespace, mixed case, `null`, and `undefined`. Returns `null`
 * if the value can't be mapped to a supported platform — callers must
 * handle the unknown case explicitly (rather than silently misrouting it).
 */
export function normalisePlatform(
  platformRaw: string | null | undefined,
): SupportedPlatform | null {
  if (typeof platformRaw !== "string") return null;
  const key = platformRaw.toLowerCase().trim();
  return (SUPPORTED_PLATFORMS as readonly string[]).includes(key)
    ? (key as SupportedPlatform)
    : null;
}

/**
 * Resolve the toast label for an OAuth completion event.
 *
 * Returns the canonical display label when the platform is known, or the
 * generic fallback ("Account") otherwise. Never throws.
 *
 * Bug history: this used to be an inline ternary that defaulted to "TikTok"
 * for any non-matching string, so a YouTube success showed a "TikTok
 * connected" toast. The fallback now goes through a single map plus a
 * defensive normalisation step.
 */
export function resolvePlatformLabel(
  platformRaw: string | null | undefined,
): string {
  const key = normalisePlatform(platformRaw);
  return key ? PLATFORM_LABELS[key] : GENERIC_PLATFORM_LABEL;
}

/**
 * Does this platform's Connect flow go through Post For Me?
 *
 * PFM-managed platforms (Instagram, TikTok) require the post-connect loop
 * to: (a) call `/api/accounts/sync-from-pfm` to reconcile the account,
 * (b) poll the videos endpoint while the feed scrape runs, and (c) poll
 * again while cross-platform matching settles.
 *
 * Non-PFM platforms (YouTube) save the account directly via Prisma in
 * their OAuth callback and use a different scrape worker — the PFM phases
 * are skipped entirely for them.
 *
 * Accepts UPPERCASE or lowercase. Unknown / null / undefined → false.
 */
export function isPfmManaged(
  platformRaw: string | null | undefined,
): boolean {
  const key = normalisePlatform(platformRaw);
  return key !== null && (PFM_MANAGED_PLATFORMS as readonly string[]).includes(key);
}

/* ------------------------------------------------------------------ *
 * Post-connect polling loop — shared pure decisions
 *
 * Both the /accounts page and the /campaigns/[id] page run a poll after
 * an OAuth connect completes: reconcile the account row (phase 1), then
 * keep refetching while the platform feed scrapes in the background
 * (phase 2). The feed scrape runs in a Next.js `after()` callback in
 * `reconcilePfmAccounts`, so it is NOT done when the OAuth callback
 * returns — the account row exists but its posts/videos land seconds
 * later. The poll must therefore keep going until the count settles,
 * and the loading indicator must ALWAYS terminate even if no count ever
 * arrives. These pure helpers encode the loop bounds + termination rules
 * so they can be unit-tested without a DOM, and so both pages share one
 * source of truth (previously the campaign page had a watchdog layer the
 * accounts page was missing — the root cause of "have to refresh for the
 * spinner to stop and videos to show").
 * ------------------------------------------------------------------ */

/** Phase-1 (account-row reconcile) poll: attempts × delay. */
export const CONNECT_PHASE1_MAX_ATTEMPTS = 8;
/** Phase-2 (feed scrape) poll: attempts × delay. */
export const CONNECT_PHASE2_MAX_ATTEMPTS = 20;
/** Delay between every poll attempt, ms. */
export const CONNECT_POLL_INTERVAL_MS = 3_000;
/**
 * Consecutive equal non-zero counts that mark the feed scrape "settled".
 * Two in a row → the background scrape has stopped writing rows.
 */
export const CONNECT_STABLE_COUNT_TARGET = 2;
/**
 * Consecutive CONFIRMED zero counts that mark a zero-post account "done".
 * A brand-new / dormant account with no posts is a VALID final state — its
 * feed will simply never write rows — so the poll must not burn the full
 * attempt budget (20 × 3s = 60s) waiting for a count that can never climb.
 * Two confirmed zeros in a row (prev==0 && count==0, so the very first
 * observation off the `-1` sentinel doesn't count) end the poll at ~9s and
 * let the connect UI complete normally. An account that later GAINS posts is
 * picked up by the regular background sync, exactly like the non-zero settle
 * path — this early exit only decides WHEN the connect spinner clears.
 */
export const CONNECT_STABLE_ZERO_TARGET = 2;
/**
 * Hard cap (ms) on the connecting spinner. If the OAuth signal never
 * reaches the opener (popup blocked, COOP severs window.opener, PFM's
 * hosted full-page redirect) AND the popup-closed watchdog never fires,
 * the spinner must still clear so the user is never trapped. Sized to
 * comfortably exceed phase 1 (8×3s = 24s) plus signal latency.
 */
export const CONNECT_SPINNER_CAP_MS = 90_000;
/**
 * Delay (ms) after the popup is detected closed before force-starting the
 * poll. Gives the postMessage / storage signal a moment to arrive first so
 * we don't double-fire (the poll itself is idempotent-guarded regardless).
 */
export const CONNECT_POPUP_CLOSED_GRACE_MS = 2_000;

/* ------------------------------------------------------------------ *
 * The spinner cap's USER-FACING outcome.
 *
 * Both /accounts and /campaigns/[id] used to clear the spinner at the cap and
 * say NOTHING — byte-identical silent branches. From the user's side the UI
 * simply reverted to "Connect" with no account and no explanation, which is
 * exactly the "I pressed connect and nothing happened" report.
 *
 * THE COPY MUST NOT CLAIM FAILURE. At 90s we genuinely cannot distinguish
 * "the user abandoned at Meta" from "the connect SUCCEEDED but COOP severed
 * window.opener so the signal never came back" — both look identical from
 * here. Telling the second group their connection failed would be a lie, and
 * a worse one than silence. So: state only what we actually know (we didn't
 * hear back), and give the one action that resolves BOTH cases — refresh,
 * which re-runs the mount-time sync-from-pfm and surfaces an account that did
 * in fact connect.
 * ------------------------------------------------------------------ */

/** Honest, non-committal copy for the spinner cap. See the block above before
 * changing the wording — "Connection failed" here would be incorrect. */
export function connectTimeoutMessage(
  platformRaw: string | null | undefined,
): string {
  const key = normalisePlatform(platformRaw);
  const source = key ? PLATFORM_LABELS[key] : "the account you were connecting";
  return `We didn't hear back from ${source}. If you finished signing in, refresh this page — the account will appear. Otherwise, try Connect again.`;
}

/**
 * Beacon the `connect_timeout` branch so the "opener never learned anything"
 * population is countable in the same `evt=oauth_failure` grep as every other
 * branch. Fire-and-forget, never throws; `send` is injectable for tests.
 */
export function reportConnectTimeout(
  platformRaw: string | null | undefined,
  send?: (url: string, body: string) => void,
): void {
  sendOAuthBeacon(
    {
      branch: "connect_timeout",
      platform: normalisePlatform(platformRaw),
      // The cap only ever arms on the popup path — the redirect path unmounts
      // the page before a timer could exist.
      transport: "popup",
    },
    send,
  );
}

/**
 * Decide whether the feed-scrape poll (phase 2) should stop.
 *
 * Stops when ANY of:
 *   - the synced count has been equal and non-zero for
 *     `CONNECT_STABLE_COUNT_TARGET` consecutive attempts (the scrape settled);
 *   - the count has been a CONFIRMED zero for `stableZeroTarget` consecutive
 *     attempts (a zero-post account is a valid final state — early-exit so the
 *     spinner clears at ~9s instead of burning the full 60s budget). This
 *     branch is OPT-IN: callers that don't pass `stableZeroCount`/
 *     `stableZeroTarget` keep the exact prior behaviour;
 *   - the attempt budget is exhausted (so the loading bar can never hang
 *     forever — termination is guaranteed by the attempt cap alone).
 */
export function shouldStopFeedPoll(input: {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly stableCount: number;
  readonly stableTarget: number;
  readonly stableZeroCount?: number;
  readonly stableZeroTarget?: number;
}): boolean {
  if (input.attempt >= input.maxAttempts) return true;
  if (input.stableCount >= input.stableTarget) return true;
  if (
    input.stableZeroTarget !== undefined &&
    input.stableZeroCount !== undefined &&
    input.stableZeroCount >= input.stableZeroTarget
  ) {
    return true;
  }
  return false;
}

/**
 * Fold a freshly-observed count into the running CONFIRMED-zero tracker.
 *
 * Returns the next stable-zero count: incremented ONLY when both the new count
 * and the previous count are exactly zero (two consecutive confirmed zeros),
 * reset to 0 the moment any non-zero count is seen. The `-1` sentinel the
 * loops seed `prevCount` with is never zero, so the very first poll can never
 * count as a "confirmed" zero — a real second observation is required. Pure so
 * the "two confirmed zeros end the poll" rule is unit-testable.
 */
export function nextStableZeroCount(input: {
  readonly count: number;
  readonly prevCount: number;
  readonly stableZeroCount: number;
}): number {
  if (input.count === 0 && input.prevCount === 0) {
    return input.stableZeroCount + 1;
  }
  return 0;
}

/**
 * Honest progress percentage (0–100) for the feed-scrape loading bar.
 *
 * The bar used to be a hardcoded `w-1/2` pulse that jumped to half and stuck
 * — it never reflected real progress. Drive it off the poll's attempt fraction
 * instead: `attempt / maxAttempts`, clamped to [0, 100]. `done` forces 100 so
 * the bar visibly completes when the loop ends — including the stable-ZERO
 * early exit, where the raw fraction would still be small. Pure + clamped so a
 * bad attempt/max can never render a >100% or negative-width bar.
 */
export function feedPollProgressPct(input: {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly done?: boolean;
}): number {
  if (input.done) return 100;
  if (input.maxAttempts <= 0) return 0;
  const pct = Math.round((input.attempt / input.maxAttempts) * 100);
  return Math.max(0, Math.min(100, pct));
}

/**
 * Fold a freshly-observed count into the running stable-count tracker.
 *
 * Returns the next stable-count: incremented when the new count is
 * non-zero and equal to the previous count, reset to 0 otherwise. Pure so
 * the "two equal non-zero counts settle the scrape" rule is testable.
 */
export function nextStableCount(input: {
  readonly count: number;
  readonly prevCount: number;
  readonly stableCount: number;
}): number {
  if (input.count > 0 && input.count === input.prevCount) {
    return input.stableCount + 1;
  }
  return 0;
}

/* ------------------------------------------------------------------ *
 * bound_elsewhere outcome parsing — shared by every sync-from-pfm caller
 *
 * Both the wizard's StepAccounts and the /campaigns/[id] connect card poll
 * `POST /api/accounts/sync-from-pfm?attach=true&campaignId=…&platform=…`
 * and need to detect the same response shape: a `boundElsewhere` array
 * (see BoundElsewhereOutcome in lib/providers/pfm-reconcile.ts) reporting
 * that the account the user is trying to connect is ACTIVELY bound to a
 * DIFFERENT campaign, so the caller should render an explicit "already
 * connected to <campaign>" state instead of looping on a silent no-op.
 * ------------------------------------------------------------------ */

/** sync-from-pfm's report that a connect target is in use on another campaign. */
export interface BoundElsewhereItem {
  readonly platform: string;
  readonly campaignId: string;
  readonly campaignName: string | null;
  /**
   * Mirrors `BoundElsewhereOutcome["reason"]` (lib/providers/pfm-reconcile.ts).
   * Missing/unrecognised → treat as the original `"bound_elsewhere"` case
   * (backward compatible with responses from before this field existed).
   */
  readonly reason?: "bound_elsewhere" | "slot_occupied";
}

/** Narrow sync-from-pfm's `boundElsewhere` array off an unknown JSON body. */
export function parseBoundElsewhere(
  raw: unknown,
): readonly BoundElsewhereItem[] {
  const list = (raw as { boundElsewhere?: unknown })?.boundElsewhere;
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (b): b is BoundElsewhereItem =>
        typeof b === "object" &&
        b !== null &&
        typeof (b as BoundElsewhereItem).platform === "string" &&
        typeof (b as BoundElsewhereItem).campaignId === "string",
    )
    .map((b) =>
      b.reason === "slot_occupied" ? { ...b, reason: "slot_occupied" as const } : { ...b, reason: "bound_elsewhere" as const },
    );
}

/* ------------------------------------------------------------------ *
 * Mobile full-page-redirect channel
 *
 * The OAuth callback can't postMessage/localStorage when it lands as a
 * full-page redirect (mobile), so it threads a single bound-elsewhere outcome
 * back as allow-listed query params (be_platform / be_campaignId /
 * be_campaignName / be_reason — see lib/oauth-callback.ts). These params are
 * ATTACKER-FORGEABLE (anyone can craft the URL), so this helper:
 *   - reads ONLY the four allow-listed keys, ignoring everything else;
 *   - length-caps every value and treats any oversized value as ABSENT
 *     (drops the whole outcome), so a 10 KB forged payload yields nothing;
 *   - funnels the result through the SAME `parseBoundElsewhere` normalization
 *     as the trusted API path, so a forged `reason` can only ever resolve to
 *     the exact literals "slot_occupied"/"bound_elsewhere", never raw.
 * The campaign name is returned as a plain string and MUST only ever be
 * rendered as inert React text (never dangerouslySetInnerHTML) — a forged URL
 * can then at worst show misleading inert copy, never execute anything.
 * ------------------------------------------------------------------ */

/** Length caps for redirect-channel params — oversized ⇒ outcome dropped. */
const REDIRECT_BE_PLATFORM_MAX = 32;
const REDIRECT_BE_CAMPAIGN_ID_MAX = 128;
const REDIRECT_BE_CAMPAIGN_NAME_MAX = 200;
const REDIRECT_BE_REASON_MAX = 32;

/**
 * Reconstruct at most one bound-elsewhere outcome from redirect query params
 * and normalize it through {@link parseBoundElsewhere}. Returns `[]` when the
 * required keys are missing, or when ANY present value exceeds its cap
 * (treated as a malformed/oversized — hence absent — payload).
 */
export function parseBoundElsewhereFromQuery(
  input: URLSearchParams | string,
): readonly BoundElsewhereItem[] {
  const params =
    typeof input === "string" ? new URLSearchParams(input) : input;

  const platform = params.get("be_platform");
  const campaignId = params.get("be_campaignId");
  // Required keys — absent ⇒ no outcome to seed.
  if (platform == null || campaignId == null) return [];
  // Oversized required keys ⇒ treat the whole payload as absent.
  if (
    platform.length > REDIRECT_BE_PLATFORM_MAX ||
    campaignId.length > REDIRECT_BE_CAMPAIGN_ID_MAX
  ) {
    return [];
  }

  const campaignNameRaw = params.get("be_campaignName");
  // Oversized name (the classic forged-10KB payload) ⇒ drop the outcome
  // entirely rather than truncate an attacker string into the UI.
  if (
    campaignNameRaw != null &&
    campaignNameRaw.length > REDIRECT_BE_CAMPAIGN_NAME_MAX
  ) {
    return [];
  }

  const reasonRaw = params.get("be_reason");
  // An oversized reason can't be a real literal — drop the outcome.
  if (reasonRaw != null && reasonRaw.length > REDIRECT_BE_REASON_MAX) {
    return [];
  }

  // Hand off to the single trusted normalizer. It re-validates platform/
  // campaignId as strings and coerces `reason` to the exact literal union
  // (unknown/garbage → "bound_elsewhere"), so no forged value survives raw.
  return parseBoundElsewhere({
    boundElsewhere: [
      {
        platform,
        campaignId,
        campaignName: campaignNameRaw,
        ...(reasonRaw != null ? { reason: reasonRaw } : {}),
      },
    ],
  });
}
