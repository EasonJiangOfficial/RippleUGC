"use client";

/**
 * AccountsContent — connect / reconnect / disconnect for the creator's social
 * accounts.
 *
 * This was `app/accounts/page.tsx` until the Auto Poster redesign
 * (docs/plans/auto-poster-redesign-prd.md §6 D5/D6). The owner deleted the
 * standalone `/accounts` ROUTE — "delete the whole surface, that page is
 * unnecessary" — and this body now renders inside a modal on the Auto Poster.
 * The file MOVED verbatim rather than being rewritten; the only changes are
 * the two that a route→modal demotion forces:
 *
 *   1. `returnPath` — the post-OAuth `history.replaceState` target is now
 *      caller-supplied. It used to be a literal `"/accounts"`, which as a
 *      modal would rewrite the host page's URL to a dead route and blow away
 *      its tab/modal state.
 *   2. The `export default` route wrapper is gone. Only the two NAMED exports
 *      (`AccountsContent`, `shouldShowReconnectButton`) remain.
 *
 * Gating note: losing `app/accounts/layout.tsx`'s
 * `redirectIfCreatorNavLocked("/accounts")` does NOT expose data. The real
 * authorization boundary is `requireSession()` in `app/api/accounts/route.ts`;
 * the nav lock is onboarding SEQUENCING only, and it transfers to the host's
 * client-side `isNavUnlocked(ACCOUNTS_SURFACE_PATH, …)` check — see
 * `components/posts/AccountsModal.tsx`.
 */

import { useCallback, useEffect, useLayoutEffect, useState, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Badge } from "@/components/shadcn/badge";
import { SelectField } from "@/components/ui/SelectField";
import { DealOptionRow, NO_DEAL_LABEL } from "@/components/posts/composer/DealOptionRow";
import { motion } from "framer-motion";
import { Instagram, Trash2, ShieldAlert, RefreshCw, FolderOpen, Link2, Pencil, ChevronDown, LogIn } from "lucide-react";
import { FacebookIcon, SnapchatIcon, TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/shadcn/dropdown-menu";
import { format } from "date-fns";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
// (hidden: auto-warmup feature disabled in UI — Auto Warmup toggle row removed)
// import { Toggle } from "@/components/ui/Toggle";

import {
  isPopupDefinitelyOpen,
  launchOAuthWithPopupFallback,
  watchPopupClosed,
} from "@/lib/oauth-popup";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { reconnectBadgeLabel } from "@/lib/posts/needs-reauth";
import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";
import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";
import { useConnectWithWarning } from "@/lib/hooks/useConnectWithWarning";
import {
  CONNECT_PHASE1_MAX_ATTEMPTS,
  CONNECT_PHASE2_MAX_ATTEMPTS,
  CONNECT_POLL_INTERVAL_MS,
  CONNECT_POPUP_CLOSED_GRACE_MS,
  CONNECT_SPINNER_CAP_MS,
  CONNECT_STABLE_COUNT_TARGET,
  CONNECT_STABLE_ZERO_TARGET,
  connectTimeoutMessage,
  feedPollProgressPct,
  nextStableCount,
  nextStableZeroCount,
  reportConnectTimeout,
  shouldStopFeedPoll,
} from "@/lib/oauth-connect-helpers";
import { formatHandle } from "@/lib/platform-display";
import {
  PLATFORM_LABELS,
  platformLabel,
} from "@/lib/community/platform-labels";
import { TikTokBusinessReconnectNotice } from "@/components/accounts/TikTokBusinessReconnectNotice";
import { BoostEndedNotice } from "@/components/campaigns/BoostEndedNotice";
import {
  isPartnerRailAccount,
  isTrackingOnlyAccount,
} from "@/lib/connected-account/rails";
import {
  TrackingOnlyBadge,
  TrackingOnlyNote,
} from "@/components/accounts/TrackingOnly";

/**
 * Post-For-Me connect-failure copy — platform + detail-slug aware.
 *
 * `detail` is the bounded, allow-listed slug threaded from
 * app/api/oauth/post-for-me/callback/route.ts (mapPfmFailureDetail in
 * lib/oauth-pfm-return.ts) — NEVER raw upstream text, so this function never
 * needs to (and must not) render `detail`/`platform` verbatim. `platform` is
 * the lowercase slug ("facebook" | "instagram" | "tiktok" | "youtube").
 *
 * Root-caused (2026-07-20 prod-log investigation): every observed
 * "post_for_me_failed" toast was PFM's hosted OAuth returning
 * isSuccess=false with error="No valid accounts found" (Facebook: no Page
 * access granted during login) or error="No code provided" (user
 * cancelled) — never an app exception. This copy replaces the previously
 * unmapped raw slug with actionable, platform-specific guidance.
 *
 * Mirrored (same platform/detail → same message) in
 * components/campaigns/wizard/JoinStepConnect.tsx's PFM failure mapping —
 * keep both in sync on any future edit.
 */
function pfmFailureCopy(
  platform: string | null | undefined,
  detail: string | null | undefined,
): string {
  if (detail === "cancelled") return "Connection was cancelled.";
  if (detail === "no_valid_accounts") {
    if (platform === "facebook") {
      return "No connectable Facebook Page was found. Make sure this Facebook login manages a Facebook Page and grant Page access during login.";
    }
    if (platform === "instagram") {
      return "No professional Instagram account was found. Reconnect using an Instagram Business or Creator account, then grant permission during login.";
    }
    if (platform === "tiktok") {
      return "No TikTok account could be linked. Please try connecting again.";
    }
    return "No connectable account was found for that login. Please try again.";
  }
  return "That connection didn't complete. Please try connecting again.";
}

/**
 * Connect-toast label for a platform slug of any casing, falling back to the
 * generic "Account" when the slug is missing or is not one we know.
 *
 * This file used to carry TWO private lowercase-keyed copies of the brand
 * casing (one here, one inside the oauth-signal effect) purely to get "TikTok"
 * and "YouTube" right. Both are gone: the casing has ONE authority now, and
 * this wrapper only supplies the fallback the toasts need.
 */
function connectToastLabel(platform: string | null | undefined): string {
  const key = String(platform ?? "").toUpperCase();
  return PLATFORM_LABELS[key as keyof typeof PLATFORM_LABELS] ?? "Account";
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  // Conditional decimals: an exact multiple prints "1M", everything else
  // "1.5M". `value % div === 0` alone cannot express that, because it cannot
  // see a value that CARRIED into this unit: 999,999,950 clears the B
  // threshold with a huge remainder, yet it displays as a whole "1B" — the
  // `.99995` thresholds put it here precisely because it rounds to 1.0. So a
  // value BELOW its own divisor is whole by construction. (Keeping the
  // divisor literal in the division is also what keeps
  // __tests__/no-private-compact-ladder.guard.test.ts able to see this ladder.)
  if (value >= 1_000_000_000 * 0.99995) {
    const whole = value % 1_000_000_000 === 0 || value < 1_000_000_000;
    return `${(value / 1_000_000_000).toFixed(whole ? 0 : 1)}B`;
  }
  if (value >= 1_000_000 * 0.99995) {
    const whole = value % 1_000_000 === 0 || value < 1_000_000;
    return `${(value / 1_000_000).toFixed(whole ? 0 : 1)}M`;
  }
  if (value >= 1_000 * 0.99995) {
    const whole = value % 1_000 === 0 || value < 1_000;
    return `${(value / 1_000).toFixed(whole ? 0 : 1)}K`;
  }
  return String(value);
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  /** Absent on stale payloads → treated as not boosted. */
  fulfilment?: "NORMAL" | "BOOSTED" | null;
  /**
   * Server-computed (GET /api/campaigns): this deal was boosted before boosted
   * posting ended and has no account of the creator's own yet. Optional so an
   * older payload shows no prompt.
   */
  boostEnded?: boolean;
}

interface ConnectedAccount {
  id: string;
  platform: string;
  username: string;
  platformUserId: string;
  provider:
    | "META_DIRECT"
    | "TIKTOK_DIRECT"
    | "YOUTUBE_DIRECT"
    | "POST_FOR_ME"
    | "PARTNER"
    | "PUBLIC_HANDLE";
  /** Server-authored: provider === "PARTNER". Never derived from accessToken. */
  partnerManaged?: boolean;
  /** Server-authored (GET /api/accounts): added by username, provider
   * PUBLIC_HANDLE. Ripple reads it; posting needs the student's own login.
   * Optional so an older payload falls back to the provider string. */
  trackingOnly?: boolean;
  tokenExpiresAt: string | null;
  createdAt: string;
  tokenExpired: boolean;
  /** Server-computed: still on Post for Me's legacy `tiktok` connection and
   * has to be connected again. NOT a health signal — the credential is fine.
   * See lib/providers/pfm-tiktok-business.ts. */
  needsTikTokBusinessReconnect?: boolean;
  tokenExpiresInDays: number | null;
  cookieLinked: boolean;
  cookieExpired: boolean;
  cookieExpiresInDays: number | null;
  autoWarmup: boolean;
  hasProxy: boolean;
  campaignId: string | null;
  campaign: Campaign | null;
  displayName: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
  followsCount: number | null;
  mediaCount: number | null;
  biography: string | null;
  website: string | null;
  profileSyncedAt: string | null;
  fbPageName: string | null;
}

/**
 * True when the account row should show the "Reconnect" button (instead of
 * the delete button) in the connected-accounts list.
 *
 * Health-sweep #40: this used to also require `platform !== TIKTOK`,
 * excluding TikTok entirely — a leftover from when TikTok's OWN tokens
 * auto-refreshed and a flagged TikTok row was assumed to be a false alarm.
 * That's no longer true for a PFM TikTok account with a genuinely dead
 * refresh token (tokenExpired is now honest for those — see
 * app/api/accounts/route.ts's needsReauthAt-driven computation) and the
 * Connect flow already re-runs cleanly for TikTok (recon-verified:
 * app/api/oauth/tiktok/route.ts routes non-admin TikTok connects through the
 * same PFM hosted-auth flow used for every other platform), so the
 * exclusion is removed — any flagged platform now gets the button.
 */
/** Platforms whose direct access tokens outlive no more than a day. */
const SHORT_LIVED_TOKEN_PLATFORMS: ReadonlySet<string> = new Set(["TIKTOK", "YOUTUBE"]);

function isPartnerManagedAccount(account: { provider?: string }): boolean {
  // ONE display predicate for "this is a partner/boosted handle" — the same
  // `isPartnerRailAccount` the composer rails read. This wrapper stays only as
  // the local name every call site in this file already uses.
  return isPartnerRailAccount(account);
}

/** Added by username (display only — the server flag, else the provider). */
function isTrackingOnly(account: {
  provider?: string;
  trackingOnly?: boolean;
}): boolean {
  return account.trackingOnly ?? isTrackingOnlyAccount(account);
}

export function shouldShowReconnectButton(
  account: Pick<ConnectedAccount, "tokenExpired"> &
    Partial<
      Pick<
        ConnectedAccount,
        "provider" | "needsTikTokBusinessReconnect" | "trackingOnly"
      >
    >,
): boolean {
  // A PARTNER handle has no creator-held credential at all — the Ripple
  // partner attaches and runs it. Telling the creator to "reconnect" one is a
  // permanent, unactionable banner. Never offer it.
  if (isPartnerManagedAccount(account)) return false;
  // A tracking-only handle never held a credential either. Its card offers
  // "Log in" (a first login, not a repair), never "Reconnect".
  if (isTrackingOnly(account)) return false;
  // Reason 1: the stored credential is dead (lib/accounts/token-expired.ts).
  // There used to be another, `needsProviderReconnect`, meaning "stored
  // against an aggregator other than the default one" — but publishing routes
  // per-row on ConnectedAccount.provider, so those accounts publish fine and
  // must NOT be told to reconnect. Removed 2026-08-20; do not reintroduce it.
  //
  // Reason 2: the account is on the OLD TikTok connection type and has to be
  // connected again on the Business rail (lib/providers/pfm-tiktok-business.ts).
  // This lives HERE, per the note on the badge below, rather than growing a
  // second Reconnect control beside this one: the inline notice explains WHY,
  // this button is the single thing you click. It also means the TikTok
  // Business reconnect inherits the campaign-carrying click handler, so
  // reconnecting can never silently detach the account from its UGC deal.
  return account.tokenExpired || account.needsTikTokBusinessReconnect === true;
}

export interface AccountsContentProps {
  /**
   * Where to rewrite the URL to once the OAuth `?success=`/`?error=` params
   * have been consumed into toasts.
   *
   * This used to be a hard-coded `"/accounts"`, which was correct while this
   * was a standalone route. It no longer is: the body renders inside a modal
   * on the Auto Poster, so rewriting to a dead route would both 404 on reload
   * and destroy the host page's tab/modal state. The HOST decides.
   */
  readonly returnPath?: string;
  /**
   * Suppress this component's own `<h1>Connected Accounts</h1>` + subtitle.
   *
   * As a ROUTE it needed a page heading. As a modal body it does not: the
   * modal's own "Your accounts" title already says what this is, and rendering
   * both stacks two headings and two descriptions of the same thing — the
   * exact redundancy this redesign exists to remove. The connect dropdown that
   * shared that header row stays put.
   */
  readonly hideHeading?: boolean;
  /**
   * Rendered immediately after the "Connect account" dropdown, in the same
   * flex row — the host's slot for whatever needs to sit beside it (the
   * modal passes its Google Drive toggle button here, per the owner's "one
   * dropdown + one Drive button, side by side" request). Kept as a plain
   * slot rather than importing Drive concerns into this file: this component
   * has no reason to know Drive exists.
   */
  readonly headerAccessory?: React.ReactNode;
}

export function AccountsContent({
  returnPath = ACCOUNTS_SURFACE_PATH,
  hideHeading = false,
  headerAccessory,
}: AccountsContentProps = {}) {
  const searchParams = useSearchParams();
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isDeleting, setIsDeleting] = useState<string | null>(null);
  // const [proxyAccount, setProxyAccount] = useState<ConnectedAccount | null>(null); // re-enable with proxy UI
  const [isPro, setIsPro] = useState(false);
  /**
   * ⛳ THE CAMPAIGN THE NEXT CONNECT BINDS TO — the fix for the first-run dead
   * loop (2026-08-14).
   *
   * WHAT WAS BROKEN. The Auto Poster's first-run checklist step 2 ("Connect a
   * TikTok or Instagram account") opens THIS surface, and this surface launched
   * `/api/oauth/<platform>` with NO campaignId. The server-side posting gate
   * (`lib/posts/require-linked-account-campaign.ts`) requires an account BOUND
   * to a campaign, so the account the checklist told the creator to connect
   * could never tick the checklist's own box — and creating a video then 403'd
   * with "Set one up at /campaigns", pointing at a campaign they already had.
   * The only escapes were the per-account `<select>` further down this page or
   * connecting from inside `/campaigns/[id]`.
   *
   * WHY THIS DOES NOT VIOLATE THE OAUTH INVARIANT. The rule in
   * `lib/oauth-pfm-pending-attach.ts` is that the ACCOUNT-LEVEL flow — the one
   * started with no campaign — "must never write a campaignId", and it still
   * does not: `setPfmPendingAttach` returns early on a null campaign, and that
   * is exactly what happens when this value is `""`. What changes here is that
   * the accounts surface now THREADS a campaign the way `/campaigns/[id]`
   * already does (`app/campaigns/[id]/page.tsx` launches
   * `/api/oauth/<platform>?campaignId=<id>`), so the connect is campaign-scoped
   * by intent rather than accidentally account-level. The OAuth route
   * re-validates ownership of the id before embedding it in state, so a forged
   * value cannot bind another creator's campaign.
   *
   * THREE STATES, and the third one matters. `null` = not decided yet (the
   * campaign list has not loaded, or it was empty); `""` = the creator
   * DELIBERATELY chose "No campaign", which preserves the account-level connect
   * the invariant above protects; a non-empty id = bind to that campaign. The
   * null/"" split exists so the auto-default below can only ever fire on a
   * genuinely undecided selection — collapsing them would let a refetch (one
   * runs after every connect poll) silently re-bind an account the creator had
   * just chosen to leave unbound.
   *
   * The default is the creator's first campaign — `/api/campaigns` is ordered
   * `createdAt: asc` and already excludes archived and master rows, which is
   * the same set the posting gate accepts — because the overwhelmingly common
   * case is one campaign, and that should need no decision at all.
   */
  const [connectCampaignId, setConnectCampaignId] = useState<string | null>(
    null,
  );
  /**
   * Did `/api/campaigns` actually ANSWER? "We asked and got nothing back" is
   * not evidence of a creator with no campaigns — and the notice below tells
   * them to go make one. On a 500 that would be a false instruction shown to
   * someone with three campaigns, which is the same "unknown rendered as
   * brand-new" failure the Auto Poster's own setup gate is documented against
   * (app/posts/create/page.tsx, `setupUnknown`). Unknown ⇒ say nothing.
   */
  const [campaignsAnswered, setCampaignsAnswered] = useState(false);
  const boostEndedDeals = campaigns.filter((c) => c.boostEnded === true);

  // Connect-flow UI state. connectingPlatform → a placeholder card with a
  // spinner while the account binds; syncingAccountIds → a loading bar on
  // each account's post count while its feed scrapes.
  const [connectingPlatform, setConnectingPlatform] = useState<
    "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK" | null
  >(null);
  const [syncingAccountIds, setSyncingAccountIds] = useState<Set<string>>(
    new Set(),
  );
  // Accounts whose profilePictureUrl failed to load. Upstream CDN URLs expire
  // (fbcdn signs them with an `oe=` deadline), and a broken <img> paints its
  // ALT TEXT, which honours neither border-radius nor object-fit — so a dead
  // avatar URL spilled a wordmark out of its circle and over the handle beside
  // it. Fall back to the platform glyph the no-avatar branch already renders.
  const [brokenAvatarIds, setBrokenAvatarIds] = useState<Set<string>>(
    new Set(),
  );
  // Attempt index of the in-flight feed-scrape poll, so the per-account
  // syncing bar shows honest progress (attempt / max) rather than a stuck
  // half-fill. One connect syncs at a time, so a single counter suffices.
  const [syncAttempt, setSyncAttempt] = useState(0);
  const pendingPlatformRef = useRef<
    "instagram" | "tiktok" | "youtube" | "facebook" | null
  >(null);
  const pollingActiveRef = useRef(false);
  // Campaign to bind the NEXT connect to. Set by a per-account Reconnect
  // click (the account's own campaign) and cleared by the platform dropdown's
  // account-level connects, which have no campaign. A ref, not state: it is
  // read inside `runConnect` in the same gesture the modal confirms, so a
  // re-render is neither needed nor wanted. Without it the Reconnect button
  // rebound the account to nothing — the creator reconnected and their
  // campaign lost the account anyway.
  const connectCampaignIdRef = useRef<string | null>(null);
  // True while an OAuth popup is in-flight. Lets the popup-closed watchdog
  // + the hard-cap timeout know a connect is still pending so they only
  // act when no completion signal has arrived yet.
  const oauthPendingRef = useRef(false);
  // Flips false on unmount. `runConnectPolling`'s phase-1/phase-2 loops
  // check this immediately after every `await` and bail out rather than
  // keep sleeping + fetching + calling setState on a component the user
  // has already navigated away from (mirrors the `mountedRef` idiom in
  // lib/hooks/useExampleVideoPolling.ts / components/alerts/useUnreadAlerts.ts).
  // This is a belt, not the only thing holding the trousers: the
  // AbortController below is what actually stops in-flight network work;
  // this flag stops the JS driving further loop iterations / setState.
  //
  // Deliberately `useLayoutEffect`, NOT `useEffect`, here: a passive effect's
  // cleanup is scheduled through React's Scheduler and is NOT guaranteed to
  // run synchronously with unmount (confirmed empirically — under real CPU
  // contention, e.g. a full 13k-test vitest run, several already-in-flight
  // 15ms poll ticks fired fetch() before a useEffect-based flag flipped,
  // because the passive-effect flush lagged the unmount by more than one
  // tick). A layout effect's cleanup runs synchronously during React's
  // commit phase, so the flag is guaranteed false before `unmount()` (or
  // the next paint) returns, closing that window.
  const isMountedRef = useRef(true);
  // Created in the SAME effect that owns isMountedRef, so both flip in the
  // same synchronous tick on unmount. Every `fetchAccounts()` call site in
  // this component — the mount effect's two calls, the modal's onSuccess
  // callback, and runConnectPolling's calls — threads this signal, so an
  // in-flight request is actually cancelled on unmount rather than merely
  // gated by a boolean check after the fact — a boolean guard can stop the
  // JS from acting on a response, but it can't stop the browser from
  // continuing to process (and eventually resolve) a network request that
  // was already dispatched before the check ran.
  const abortControllerRef = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    isMountedRef.current = true;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    return () => {
      isMountedRef.current = false;
      controller.abort();
    };
  }, []);

  // Track every timer the connect flow spawns so we can clear them on
  // unmount + once polling concludes — otherwise the popup-closed interval
  // and the spinner hard-cap keep firing on a navigated-away component
  // (setState-on-unmounted warnings + a slow per-click leak). Mirrors the
  // campaign page's hardened startConnect.
  const connectTimersRef = useRef<{
    interval: number | null;
    timeouts: number[];
  }>({ interval: null, timeouts: [] });
  /** Disposer for the current `watchPopupClosed` poll (idempotent, safe to
   * call when nothing is being watched). Cleared alongside the timers so the
   * watcher can never outlive the connect it belongs to, or the component. */
  const closeWatchRef = useRef<() => void>(() => {});
  const clearConnectTimers = useCallback(() => {
    const { interval, timeouts } = connectTimersRef.current;
    if (interval !== null) window.clearInterval(interval);
    for (const t of timeouts) window.clearTimeout(t);
    connectTimersRef.current = { interval: null, timeouts: [] };
    closeWatchRef.current();
    closeWatchRef.current = () => {};
  }, []);
  useEffect(() => () => clearConnectTimers(), [clearConnectTimers]);

  const toast = useToast();

  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => (r.ok ? r.json() : null))
      // ⚠️ 2026-08-14 — `proFeaturesAvailable`, NOT `isPro || trial.isTrialing`.
      // The eighth surface of the entitlement drift fixed in ba532a40. Its only
      // consumer today is the commented-out Auto Warmup block below, so this
      // was harmless — which is precisely why it had to be fixed now: whoever
      // un-comments that block would otherwise wake up a Pro control for a
      // trial-funded creator that `isProTierFeatureEligible` then refuses,
      // reintroducing the exact drift by restoring old UI rather than by
      // writing new UI. Same server field every other client gate reads
      // (GET /api/user/plan, lib/plan.ts getPlanStatus).
      .then((d) => setIsPro(Boolean(d?.proFeaturesAvailable)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    // Reconcile any Post for Me connections the user completed on PFM's
    // hosted success page (where our callback never fires). The endpoint
    // pulls /v1/social-accounts?external_id=<user>, upserts ConnectedAccount
    // rows, and kicks off a feed sync. Safe to fire on every mount —
    // returns 503 cleanly for admin users / when POST_FOR_ME_API_KEY isn't
    // set, and is idempotent otherwise.
    fetch("/api/accounts/sync-from-pfm", { method: "POST" })
      .then(() => fetchAccounts(abortControllerRef.current?.signal))
      .catch(() => {});

    fetchAccounts(abortControllerRef.current?.signal);
    fetchCampaigns();

    // Show toast from OAuth redirect query params
    const error = searchParams.get("error");
    const detail = searchParams.get("detail");
    const success = searchParams.get("success");
    // The written failure sentence, put on the URL by the callback that failed.
    // Its only writer was the Outstand callback, deleted with that provider in
    // PR #1509, so NO live callback sets it today — this read is kept because
    // the contract is the right one: a callback that knows which step broke
    // should say so, and that sentence is ALWAYS preferred over anything we
    // could compose here. Read before the replaceState below strips it.
    const message = searchParams.get("message");

    // Independent of the success/error chain below: the connect succeeded but the
    // account was recycled from a previous (non-paying) RippleUGC account, so the
    // fresh trial was revoked. Surfaced alongside the "connected!" toast.
    if (searchParams.get("notice") === "trial_recycled") {
      toast.error(
        "This account was used on a previous RippleUGC account, so your free trial doesn't carry over. Choose Lite, Pro or Max to keep going.",
      );
    }

    if (error === "instagram_denied") {
      toast.error("Instagram authorization was denied.");
    } else if (error === "instagram_failed") {
      toast.error(`Instagram connection failed: ${detail ? decodeURIComponent(detail) : "Unknown error"}`);
    } else if (error === "session_expired") {
      toast.error("Your session expired during Instagram login. Please log in again and retry.");
    } else if (error === "invalid_state") {
      toast.error("Instagram login session was invalid. Please retry. The link may have expired.");
    } else if (error === "youtube_denied") {
      toast.error("YouTube authorization was denied.");
    } else if (error === "youtube_failed") {
      toast.error(`YouTube connection failed: ${detail ? decodeURIComponent(detail) : "Unknown error"}`);
    } else if (error === "youtube_no_channel") {
      toast.error("No YouTube channel found for that Google account.");
    } else if (error === "account_in_use") {
      toast.error(
        "That account is already connected to another RippleUGC account. Disconnect it there first, then connect it here.",
      );
    } else if (error === "post_for_me_failed") {
      // Full-page (mobile / popup-blocked) redirect return — platform rides
      // its own allow-listed query param here (added alongside detail by the
      // callback), since this branch has no popup payload to read it from.
      const platform = searchParams.get("platform");
      const label = connectToastLabel(platform);
      toast.error(`${label} connection failed: ${pfmFailureCopy(platform, detail)}`);
    } else if (success === "instagram") {
      toast.success("Instagram connected successfully!");
    } else if (success === "tiktok") {
      toast.success("TikTok connected successfully!");
    } else if (success === "youtube") {
      toast.success("YouTube connected successfully!");
    } else if (success === "facebook") {
      toast.success("Facebook connected successfully!");
    } else if (error) {
      // Catch-all. Every branch above is a code this file happens to know; the
      // chain used to simply END here, so ANY other `?error=` (every Outstand
      // one: outstand_failed, outstand_state_invalid, outstand_unavailable)
      // produced no toast at all, and the replaceState below then deleted the
      // evidence from the URL. A creator on mobile saw a byte-identical page
      // and tapped Reconnect again. Show the callback's own sentence when it
      // wrote one, and a legible fallback when it did not — never the raw slug.
      toast.error(
        message ??
          "We could not finish connecting that account. Please try again.",
      );
    }

    // Mobile redirect return: the connect completed via a full-page redirect
    // (no popup), so the postMessage/storage/focus signals never fired. Kick
    // the same post-connect polling loop the popup path uses so the account
    // row + its scraped posts appear without a manual refresh. Guarded by
    // pollingActiveRef inside runConnectPolling, so it's safe if some other
    // signal also fires.
    if (
      success === "instagram" ||
      success === "tiktok" ||
      success === "youtube" ||
      success === "facebook"
    ) {
      void runConnectPolling(success);
    }

    if (error || success) {
      window.history.replaceState({}, "", returnPath);
    }
  }, [searchParams, returnPath]);

  // Listen for OAuth popup completion (success AND failure).
  //
  // Modern browsers (esp. Chrome with COOP) break window.opener after the
  // popup navigates to instagram.com, so postMessage may never reach us.
  // We listen on THREE signals so at least one always fires:
  //   1. postMessage from popup (best-case, fastest)
  //   2. storage event — popup writes oauth_signal to localStorage; the
  //      browser fires `storage` in OTHER tabs same-origin (works even if
  //      window.opener is severed)
  //   3. window focus event — when the popup closes, the parent regains
  //      focus; if a recent oauth_signal exists, refetch
  useEffect(() => {
    const reasonText: Record<string, string> = {
      instagram_denied: "you cancelled the authorization",
      instagram_failed: "the token exchange failed, check Railway logs for details",
      session_expired: "your RippleUGC session expired during login, please try again",
      invalid_state: "the OAuth session was invalid, please retry",
    };
    // Track which signal IDs we've already shown a toast for, to prevent
    // duplicates when multiple signals fire (postMessage + storage + focus).
    const handled = new Set<string>();

    function handle(payload: {
      type?: string;
      platform?: string;
      success?: boolean;
      errorReason?: string | null;
      detail?: string | null;
      /** The callback's own written failure sentence, threaded through the
       *  popup bridge by lib/oauth-callback.ts. Preferred over every mapping
       *  below when present. */
      message?: string | null;
      ts?: number;
    }) {
      if (payload?.type !== "oauth_complete") return;
      // Use ts as dedup key when present, otherwise platform+success.
      const key =
        typeof payload.ts === "number"
          ? `${payload.ts}`
          : `${payload.platform ?? "unknown"}-${payload.success ?? false}-${Date.now()}`;
      if (handled.has(key)) return;
      handled.add(key);
      // Drop old entries to prevent unbounded growth (10 max).
      if (handled.size > 10) {
        const first = handled.values().next().value;
        if (first) handled.delete(first);
      }

      // A completion signal reached us — the connect is no longer "pending"
      // from the watchdog's POV (whether it succeeded or failed).
      oauthPendingRef.current = false;

      const label = connectToastLabel(payload.platform);
      if (payload.success) {
        toast.success(`${label} account connected!`);
        // Poll-until-synced: reconcile the PFM account, then keep
        // refetching while its feed scrapes — account + posts appear
        // with no manual refresh.
        void runConnectPolling(
          payload.platform ?? pendingPlatformRef.current ?? "",
        );
      } else {
        const reason = typeof payload.errorReason === "string" ? payload.errorReason : null;
        const detail = typeof payload.detail === "string" ? payload.detail : null;
        const written =
          typeof payload.message === "string" && payload.message.trim()
            ? payload.message.trim()
            : null;
        if (written) {
          // The callback wrote a full sentence for this exact failure. Show it
          // verbatim rather than gluing it onto a prefix that would repeat what
          // the sentence already says.
          toast.error(written);
        } else {
          const explanation =
            reason === "post_for_me_failed"
              ? pfmFailureCopy(payload.platform ?? null, detail)
              : reason
                ? (reasonText[reason] ??
                  // NEVER `?? reason` — that printed the raw slug at the
                  // creator ("TikTok connection failed: outstand_failed").
                  "something went wrong on the way back, please try again")
                : "unknown error";
          toast.error(`${label} connection failed: ${explanation}`);
        }
        // Failure path: clear the connecting spinner the click set, since
        // no account will arrive. Watchdogs are now obsolete.
        setConnectingPlatform(null);
        clearConnectTimers();
      }
    }

    // Signal 1: postMessage from popup
    function onMessage(e: MessageEvent) {
      if (e.origin !== window.location.origin) return;
      handle(e.data);
    }

    // Signal 2: storage event — popup writes oauth_signal to localStorage,
    // browser fires `storage` in OTHER tabs of the same origin. This works
    // even when window.opener is broken by COOP.
    function onStorage(e: StorageEvent) {
      if (e.key !== "oauth_signal" || !e.newValue) return;
      try {
        handle(JSON.parse(e.newValue));
      } catch {
        // Ignore malformed payloads
      }
    }

    // Signal 3: when parent regains focus, check localStorage for a recent
    // oauth_signal. Catches the case where popup wrote the signal BEFORE
    // this listener was registered, or where the storage event was missed.
    function onFocus() {
      try {
        const raw = localStorage.getItem("oauth_signal");
        if (raw) {
          const payload = JSON.parse(raw) as { ts?: number };
          // Only act on signals from the last 60 seconds — avoids re-firing
          // for stale signals from previous OAuth sessions.
          if (
            typeof payload.ts === "number" &&
            Date.now() - payload.ts < 60_000
          ) {
            handle(payload as Parameters<typeof handle>[0]);
            // Clear so a future focus doesn't trigger again
            localStorage.removeItem("oauth_signal");
            return;
          }
        }
      } catch {
        // Ignore malformed entries
      }
      // Ultimate fallback: the user returned to this tab after an OAuth
      // popup but NO usable signal was found — postMessage + storage both
      // failed (COOP severs window.opener, popup blocked, or PFM's hosted
      // full-page redirect, where none of those signals ever fire). Run the
      // poll anyway off the platform recorded at click time so the account
      // and its posts still appear without a manual refresh.
      if (oauthPendingRef.current && pendingPlatformRef.current) {
        oauthPendingRef.current = false;
        void runConnectPolling(pendingPlatformRef.current);
      }
    }

    window.addEventListener("message", onMessage);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // Returns the fresh accounts list so the post-connect polling loop can
  // inspect it without waiting on a React state flush. Accepts an optional
  // AbortSignal — runConnectPolling threads through the mount-scoped
  // controller's signal so this request is actually cancelled (not merely
  // ignored) if the component unmounts while it's in flight.
  const fetchAccounts = async (
    signal?: AbortSignal,
  ): Promise<ConnectedAccount[]> => {
    try {
      const res = await fetch("/api/accounts", { signal });
      if (res.ok) {
        const data = await safeJson<ConnectedAccount[]>(res);
        if (data === null) return [];
        // Boosted posting ended 2026-10-21. A PARTNER row (the retired boosted
        // rail's token-less handle) can neither be posted to nor managed by the
        // creator, so it is never listed.
        const own = data.filter((a) => !isPartnerManagedAccount(a));
        setAccounts(own);
        return own;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        // Clean exit — the component unmounted while this request was in
        // flight. Expected, not an error; don't log it, and skip the
        // setState below (isMountedRef is already false by the time an
        // abort fires, since both flip in the same unmount tick).
        return [];
      }
      console.error(err);
    } finally {
      if (isMountedRef.current) setIsLoading(false);
    }
    return [];
  };

  // Begin a Connect popup, recording the platform for the focus fallback.
  //
  // The connecting spinner is set SYNCHRONOUSLY here (not inside
  // runConnectPolling) so the placeholder card appears the instant the
  // user clicks — the polling loop only fires once an OAuth signal
  // arrives, which can be 10s+ later. Two watchdogs guarantee the spinner
  // always resolves and the account/posts appear without a manual refresh,
  // mirroring the campaign page's hardened flow:
  //   1. popup-closed interval → force the poll if the popup closes and no
  //      signal arrives (PFM hosted redirect + COOP, where postMessage /
  //      storage / focus never reach the opener).
  //   2. hard cap → clear the spinner after CONNECT_SPINNER_CAP_MS if a
  //      poll never even started, so the UI is never trapped in a spinner.
  //
  // This is the RAW connect action. It is NOT wired to buttons directly —
  // every Connect/Reconnect button goes through `startConnect` below, which
  // gates this behind the warmed-up-account warning modal (fires every time).
  const runConnect = (
    platform: "instagram" | "tiktok" | "youtube" | "facebook",
  ) => {
    oauthPendingRef.current = true;
    pendingPlatformRef.current = platform;
    setConnectingPlatform(
      platform.toUpperCase() as "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK",
    );

    // ⛳ CAMPAIGN-SCOPED BY DEFAULT (see `connectCampaignId`'s docblock). The
    // same shape `/campaigns/[id]` and the signup wizard's StepAccounts already
    // launch, so all three connect entry points now produce an account the
    // posting gate accepts. An empty/undecided selection falls back to the
    // bare account-level URL — byte-identical to the old behaviour, and the
    // path `lib/oauth-pfm-pending-attach.ts` requires to write no campaignId.
    //
    // TWO SOURCES, REF FIRST. A per-account Reconnect click sets
    // `connectCampaignIdRef` to THAT account's campaign, and must win — without
    // it the reconnect rebound the account to whatever the page-level dropdown
    // happened to show. The dropdown's own connects clear the ref to null, so
    // they fall through to the "Posts go to" selection here.
    const campaignId = connectCampaignIdRef.current ?? connectCampaignId;
    const launch = launchOAuthWithPopupFallback(
      campaignId
        ? `/api/oauth/${platform}?campaignId=${encodeURIComponent(campaignId)}`
        : `/api/oauth/${platform}`,
    );

    // Mobile path — OR a desktop popup the browser BLOCKED (window.open →
    // null), which launchOAuthWithPopupFallback converts into the same same-tab
    // redirect: the page is doing a full-page redirect to the OAuth route and
    // is about to unmount. There is no opener to watch and no spinner to cap —
    // the user lands back on the accounts surface (`?accounts=1&success=…`,
    // see lib/accounts-surface.ts) after the callback, where the mount effect
    // reads the query param + re-fetches.
    if (launch.mode === "redirect") return;

    const popup = launch.window;

    // Watchdog 1: the user closed the popup. CANCEL — clear the spinner.
    //
    // Reported by the owner: exiting the OAuth window left the card stuck on
    // "Connecting … account" with a loading bar. This branch was the cause. It
    // used to force-start `runConnectPolling`, and phase 1 of that loop falls
    // back to "any account of this platform" when it can't spot a brand-new
    // row. On a RECONNECT — and on any connect for a platform the creator
    // already has an account on — that fallback matched the pre-existing row
    // on the very first attempt, so an ABANDONED connect walked straight into
    // phase 2 and painted a "Syncing…" progress bar over an account nobody had
    // touched, for up to 20 × 3s. Cancelling is what the user asked for and
    // what actually happened.
    //
    // We still reconcile once before clearing, because the popup closing is
    // ALSO how a genuine success looks when no signal can reach this tab (PFM's
    // hosted redirect, or COOP severing window.opener). That case gets its row
    // from the refetch below — it just no longer fakes a feed sync to get it.
    //
    // Mechanism: `watchPopupClosed`, the one documented popup-close watcher,
    // replacing the hand-rolled interval that used to live here. It treats an
    // unreadable (COOP-severed) handle as STILL OPEN, so a cross-origin access
    // error can never fire a false cancel; the hard cap below stays the
    // backstop for a handle that never becomes readable again. The mobile /
    // popup-blocked redirect path returned above, before any of this — there is
    // no popup to watch and the page is unloading.
    closeWatchRef.current = watchPopupClosed(popup, () => {
      const t = window.setTimeout(() => {
        // A real signal landed inside the grace window, or a poll is already
        // running — leave both alone.
        if (!oauthPendingRef.current || pollingActiveRef.current) return;
        oauthPendingRef.current = false;
        setConnectingPlatform(null);
        // One reconcile + refetch, so a connect that DID complete without a
        // signal still shows up. Fire-and-forget; failures are silent because
        // the spinner is already gone.
        void fetch("/api/accounts/sync-from-pfm", { method: "POST" })
          .catch(() => {})
          .finally(() => {
            if (isMountedRef.current) {
              void fetchAccounts(abortControllerRef.current?.signal);
            }
          });
        clearConnectTimers();
      }, CONNECT_POPUP_CLOSED_GRACE_MS);
      connectTimersRef.current.timeouts.push(t);
    });

    // Watchdog 2: hard cap on the spinner. If polling hasn't started by
    // CONNECT_SPINNER_CAP_MS, clear loading state so the user is never
    // trapped in an infinite spinner — and SAY SO. Clearing the spinner in
    // silence (the old behaviour) left the page looking exactly like it did
    // before the click, which is the literal "I pressed connect and nothing
    // happened" report. The copy is deliberately non-committal: at 90s we
    // cannot tell an abandoned connect from a successful one whose opener was
    // severed by COOP, so it must not claim the connection failed.
    //
    // ...but ONLY when the attempt is not visibly still in flight. The popup
    // handle we already hold is the discriminator: a user 90s into the PFM
    // interstitial + Meta login + reCAPTCHA + 2FA is mid-consent, not
    // abandoned, and firing here would show a red error for a connect that is
    // about to succeed AND count a live popup in the `connect_timeout` metric.
    // Leaving `oauthPendingRef` set is load-bearing: watchdog 1 above needs it
    // to force the poll when the popup finally closes, so the account appears
    // without a manual refresh. Strict check (mirrors JoinStepConnect's
    // R5-NEW-1): a severed/throwing/null handle is NOT "provably open" and
    // falls through to clear, so the cap still backstops a COOP-severed popup.
    const cap = window.setTimeout(() => {
      if (isPopupDefinitelyOpen(popup)) return;
      if (!pollingActiveRef.current) {
        setConnectingPlatform(null);
        oauthPendingRef.current = false;
        reportConnectTimeout(platform);
        toast.error(connectTimeoutMessage(platform));
      }
    }, CONNECT_SPINNER_CAP_MS);
    connectTimersRef.current.timeouts.push(cap);
  };

  // Gate every connect-initiation behind the warmed-up-account warning.
  // `startConnect` opens the warning modal; only on "I understand — continue"
  // does it run `runConnect` (which opens the OAuth popup). Fires every time,
  // from every button — there is no path to OAuth that skips the warning.
  const { requestConnect: startConnect, modalProps: connectWarningProps } =
    useConnectWithWarning(runConnect);

  // Poll after a connect completes: reconcile the PFM account, then keep
  // refetching while its feed scrapes — account + posts appear with no
  // manual refresh.
  const runConnectPolling = async (platformRaw: string) => {
    // Guard the very entry point too — an event (postMessage/storage/focus)
    // that fires in the same tick as unmount, before its listener's cleanup
    // has run, must not even start the loop.
    if (!isMountedRef.current) return;
    const P = platformRaw.toUpperCase() as
      | "INSTAGRAM"
      | "TIKTOK"
      | "YOUTUBE"
      | "FACEBOOK";
    if (
      P !== "INSTAGRAM" &&
      P !== "TIKTOK" &&
      P !== "YOUTUBE" &&
      P !== "FACEBOOK"
    ) {
      return;
    }
    if (pollingActiveRef.current) return;
    pollingActiveRef.current = true;
    setConnectingPlatform(P);
    const signal = abortControllerRef.current?.signal;
    try {
      // Phase 1 — connect: reconcile + wait for the account row.
      // `before` is captured from a fresh fetch (not React state) to
      // avoid a stale closure inside the OAuth-listener effect. The
      // mount-scoped AbortSignal is threaded through so this request is
      // actually cancelled — not just ignored — if unmount happens while
      // it's in flight.
      let newId: string | null = null;
      const before = new Set((await fetchAccounts(signal)).map((a) => a.id));
      // Bail immediately if the page was navigated away from while that
      // first fetch was in flight — no point starting the poll loop.
      if (!isMountedRef.current) return;
      for (let i = 0; i < CONNECT_PHASE1_MAX_ATTEMPTS && !newId; i++) {
        await fetch("/api/accounts/sync-from-pfm", {
          method: "POST",
          signal,
        }).catch(() => {});
        if (!isMountedRef.current) return;
        const data = await fetchAccounts(signal);
        if (!isMountedRef.current) return;
        const fresh = data.find(
          (a) => a.platform.toUpperCase() === P && !before.has(a.id),
        );
        // Fall back to any account of this platform if we can't spot a
        // brand-new id (e.g. reconnect of an existing row). Never a
        // tracking-only row: it was there before the "Log in" click, so
        // matching it would end the wait before the login row lands.
        newId =
          fresh?.id ??
          data.find(
            (a) => a.platform.toUpperCase() === P && !isTrackingOnly(a),
          )?.id ??
          null;
        if (!newId) {
          await new Promise((r) => setTimeout(r, CONNECT_POLL_INTERVAL_MS));
          // Component may have unmounted during the sleep — re-check
          // before the next iteration fires another fetch.
          if (!isMountedRef.current) return;
        }
      }
      if (isMountedRef.current) setConnectingPlatform(null);
      if (!newId || !isMountedRef.current) return;
      // Phase 2 — sync: posts scrape in the background. Poll until the
      // account's post count stops climbing (data-driven, not a fixed
      // timer) so the loading bar clears as soon as the feed is in. The
      // attempt cap guarantees this terminates even if the count never
      // arrives (e.g. a brand-new account with zero posts) — the loading
      // bar can never hang forever.
      setSyncingAccountIds((prev) => new Set(prev).add(newId!));
      setSyncAttempt(0);
      let stableCount = 0;
      let stableZeroCount = 0;
      let prevMediaCount = -1;
      for (let i = 0; ; i++) {
        await new Promise((r) => setTimeout(r, CONNECT_POLL_INTERVAL_MS));
        // The component may have unmounted while we slept — bail out
        // BEFORE firing the next fetch, rather than keep polling (and
        // touching state) on a page the user has already left.
        if (!isMountedRef.current) return;
        const data = await fetchAccounts(signal);
        if (!isMountedRef.current) return;
        const count = data.find((a) => a.id === newId)?.mediaCount ?? 0;
        stableCount = nextStableCount({
          count,
          prevCount: prevMediaCount,
          stableCount,
        });
        stableZeroCount = nextStableZeroCount({
          count,
          prevCount: prevMediaCount,
          stableZeroCount,
        });
        prevMediaCount = count;
        setSyncAttempt(i + 1);
        // Settle (two equal non-zero counts), zero-post early exit (two
        // confirmed zeros — a 0-post account is a valid final state, clears at
        // ~9s not 60s), or the attempt cap (guaranteed termination).
        if (
          shouldStopFeedPoll({
            attempt: i + 1,
            maxAttempts: CONNECT_PHASE2_MAX_ATTEMPTS,
            stableCount,
            stableTarget: CONNECT_STABLE_COUNT_TARGET,
            stableZeroCount,
            stableZeroTarget: CONNECT_STABLE_ZERO_TARGET,
          })
        ) {
          break;
        }
      }
      // Fill to 100% on completion (incl. the zero early exit) before the bar
      // unmounts, so progress reads finished rather than frozen mid-fill.
      if (isMountedRef.current) setSyncAttempt(CONNECT_PHASE2_MAX_ATTEMPTS);
    } finally {
      if (isMountedRef.current) {
        setConnectingPlatform(null);
        if (pollingActiveRef.current) {
          setSyncingAccountIds(new Set());
        }
      }
      pollingActiveRef.current = false;
      // Watchdog timers from startConnect are obsolete once polling
      // concludes (success or failure) — clear them so they don't leak.
      clearConnectTimers();
    }
  };

  const fetchCampaigns = async () => {
    try {
      const res = await fetch("/api/campaigns");
      if (res.ok) {
        const data = await res.json();
        setCampaigns(data);
        // Default the connect target to the first campaign, but ONLY while the
        // selection is still undecided (`null`). An explicit "" ("No campaign")
        // or an explicit pick survives every later refetch — and there is one
        // after each connect poll.
        if (Array.isArray(data) && data.length > 0) {
          setConnectCampaignId((prev) =>
            prev === null ? (data[0] as Campaign).id : prev,
          );
        }
        if (Array.isArray(data)) setCampaignsAnswered(true);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleCampaignChange = async (accountId: string, campaignId: string) => {
    try {
      const res = await fetch(`/api/accounts/${accountId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaignId: campaignId || null }),
      });
      if (res.ok) {
        const updated = await res.json();
        setAccounts((prev) =>
          prev.map((a) =>
            a.id === accountId
              ? { ...a, campaignId: updated.campaignId, campaign: updated.campaign }
              : a
          )
        );
        toast.success("UGC Deal assignment updated");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to update UGC deal");
      }
    } catch {
      toast.error("Failed to update UGC deal");
    }
  };

  const handleDelete = async (id: string, trackingOnly = false) => {
    // A tracking-only row is a soft disconnect on the server: Ripple stops
    // reading it and keeps the views it already has.
    const question = trackingOnly
      ? "Stop tracking this account? The views Ripple already has stay."
      : "Are you sure you want to disconnect this account?";
    if (!confirm(question)) return;
    setIsDeleting(id);
    try {
      const res = await fetch(`/api/accounts/${id}`, { method: "DELETE" });
      if (res.ok) {
        setAccounts((prev) => prev.filter((a) => a.id !== id));
        toast.success(trackingOnly ? "Account removed" : "Account disconnected");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to disconnect account");
      }
    } catch {
      toast.error("Failed to disconnect account");
    } finally {
      setIsDeleting(null);
    }
  };

  // TikTok-via-PFM rename: PFM exposes TikTok's *display_name* as the
  // username (no `user.info.profile` scope), so we let users override it
  // with their real @handle here. PATCH validates the input and rejects
  // anything that isn't TIKTOK + POST_FOR_ME.
  const handleRenameTikTok = async (account: ConnectedAccount) => {
    const next = window.prompt(
      "Enter your TikTok @handle (letters, numbers, dots, underscores, no @)",
      account.username,
    );
    if (next === null) return;
    const trimmed = next.trim().replace(/^@/, "");
    if (!trimmed || trimmed === account.username) return;
    try {
      const res = await fetch(`/api/accounts/${account.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: trimmed }),
      });
      if (res.ok) {
        const updated = await res.json();
        setAccounts((prev) =>
          prev.map((a) =>
            a.id === account.id ? { ...a, username: updated.username } : a,
          ),
        );
        toast.success("Username updated");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to update username");
      }
    } catch {
      toast.error("Failed to update username");
    }
  };

  // (hidden: auto-warmup feature disabled in UI — Auto Warmup toggle row + its
  // empty-state CTA were removed, so this handler is now unused. Backend route
  // /api/accounts/[id]/auto-warmup stays intact. Restore alongside the toggle.)
  // const handleToggleAutoWarmup = async (accountId: string, currentValue: boolean) => {
  //   try {
  //     const res = await fetch(`/api/accounts/${accountId}/auto-warmup`, {
  //       method: "PATCH",
  //       headers: { "Content-Type": "application/json" },
  //       body: JSON.stringify({ autoWarmup: !currentValue }),
  //     });
  //     if (res.ok) {
  //       setAccounts((prev) =>
  //         prev.map((a) =>
  //           a.id === accountId ? { ...a, autoWarmup: !currentValue } : a
  //         )
  //       );
  //       toast.success(`Auto warmup ${!currentValue ? "enabled" : "disabled"}`);
  //     } else {
  //       const d = await res.json().catch(() => ({}));
  //       toast.error(d.error || "Failed to toggle auto warmup");
  //     }
  //   } catch {
  //     toast.error("Failed to toggle auto warmup");
  //   }
  // };

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  return (
    <div className="space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div
        className={`flex flex-col gap-3 sm:flex-row sm:items-end ${
          hideHeading ? "sm:justify-start" : "sm:justify-between"
        }`}
      >
        {!hideHeading && (
          <div className="min-w-0">
            <h1 className="text-heading-3 text-themed">Connected Accounts</h1>
            <p className="mt-1.5 text-body-sm text-themed-muted">
              Manage your connected social channels and schedule posts.
            </p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {/* (removed: the "Link Accounts to Auto Warmup" CTA, its Pro-gate
              toast, and BatchLinkCookiesModal. The modal drove the Cookie
              Bridge extension — clear the user's Instagram/TikTok cookies,
              open a popup on the real platform login, poll for the resulting
              `sessionid`, upload it here. Google Safe Browsing reads that, and
              the extension download that fed it, as "installing unwanted
              software" and "revealing personal information". Deleted rather
              than hidden: see __tests__/no-installable-downloads.test.ts.)

          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              if (!isPro) {
                toast.error("Auto warmup is a Pro feature. Upgrade to link accounts.");
                return;
              }
              setShowBatchLink(true);
            }}
            disabled={accounts.length === 0}
            className={!isPro ? "opacity-50 cursor-not-allowed" : ""}
          >
            <Link2 className="w-4 h-4 mr-1.5" />
            Link Accounts to Auto Warmup
          </Button>
          */}
          {/* One dropdown replaces the four per-platform buttons (owner,
              2026-08-03: "instead of having each button be like a different
              platform, have one dropdown ... connects and then have another
              button beside that for the Google Drive"). Each item still runs
              exactly the platform's pre-existing connect path — `startConnect`
              is the SAME gated entry point every button called before, so the
              warmed-up-account warning still fires for every platform, every
              time (useConnectWithWarning has no per-platform opt-out). */}
          {/* ⛳ WHERE THE NEXT CONNECT LANDS. Sits BEFORE the Connect dropdown
              because it is read first: the creator picks the destination, then
              the platform. Hidden entirely when there are no campaigns — there
              is nothing to choose, and the notice below the header says what
              to do instead.

              DESIGN (docs/design/ripple-v2-visual-spec.md): the label is a
              micro caps eyebrow in Inter (a quiet, non-interactive label — caps
              are legal here and only here); the picker is the app's standard
              dropdown at 36px, rounded like the Connect button beside it
              (owner 2026-10-29: "the ui need to match"). */}
          {campaigns.length > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                Posts go to
              </span>
              <SelectField
                data-testid="connect-campaign-target"
                aria-label="UGC Deal the next connected account joins"
                value={connectCampaignId ?? ""}
                onValueChange={setConnectCampaignId}
                className="h-9 w-auto min-w-[9rem] max-w-[12rem]"
                options={[
                  ...campaigns.map((c) => ({
                    value: c.id,
                    label: <DealOptionRow compact campaign={c} />,
                    textValue: c.name,
                  })),
                  // Last, not first: binding is the outcome that works, so the
                  // deliberate account-level connect must be a choice the
                  // creator scrolls to rather than the one they land on. ""
                  // is a real choice here (account-level connect), not a
                  // placeholder.
                  {
                    value: "",
                    label: <DealOptionRow compact campaign={null} />,
                    textValue: NO_DEAL_LABEL,
                  },
                ]}
              />
            </div>
          )}
          {(
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="connect-account-trigger"
                /* Ghost, not filled: connecting an account is the one action
                   on this page, but spec §6 wants a hairline ghost unless it
                   is THE primary, and the per-card Reconnect already carries
                   the filled accent when an account needs one. */
                className="group/connect inline-flex min-h-11 items-center gap-2 rounded-md border border-themed-strong bg-transparent px-3 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] data-[state=open]:bg-[var(--surface-hover)] sm:min-h-9"
              >
                Connect account
                <ChevronDown
                  className="h-4 w-4 text-themed-dim transition-transform group-data-[state=open]/connect:rotate-180"
                  aria-hidden
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-48"
            >
              <DropdownMenuItem
                data-tutorial="connect-instagram"
                className="gap-2"
                onSelect={() => {
                  connectCampaignIdRef.current = null;
                  startConnect("instagram");
                }}
              >
                <Instagram className="h-4 w-4 text-instagram" />
                Instagram
              </DropdownMenuItem>
              <DropdownMenuItem
                data-tutorial="connect-tiktok"
                className="gap-2"
                onSelect={() => {
                  connectCampaignIdRef.current = null;
                  startConnect("tiktok");
                }}
              >
                <TikTokIcon className="h-4 w-4" />
                TikTok
              </DropdownMenuItem>
              <DropdownMenuItem
                data-tutorial="connect-youtube"
                className="gap-2"
                onSelect={() => {
                  connectCampaignIdRef.current = null;
                  startConnect("youtube");
                }}
              >
                <YouTubeIcon className="h-4 w-4" />
                YouTube
              </DropdownMenuItem>
              <DropdownMenuItem
                data-tutorial="connect-facebook"
                className="gap-2"
                onSelect={() => {
                  connectCampaignIdRef.current = null;
                  startConnect("facebook");
                }}
              >
                <FacebookIcon className="h-4 w-4" />
                Facebook
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          )}
          {headerAccessory}
        </div>
      </div>

      {/* ⛳ "CONNECT AN ACCOUNT" IS MEANINGLESS BEFORE A CAMPAIGN EXISTS, and
          saying nothing was half the dead loop: a creator with no campaign
          connected an account here, saw it listed, and then got a 403 on their
          first video pointing at a campaign they had never made.

          Connect is deliberately NOT disabled. Blocking it would trade one dead
          end for another (a creator who genuinely wants an account-level
          connection, or one for whom /campaigns is failing, would have no way
          forward at all), and the account they connect is still recoverable
          through the per-account campaign picker on its card. What was missing
          was the ORDER, stated plainly, with the campaign step one press away.
          The first-run checklist already enforces the same order — it shows
          only "Set up a campaign" until one exists — so this is the same
          sentence for the creator who reached this surface by another door. */}
      {campaignsAnswered && campaigns.length === 0 && (
        <PlanRefusalNotice
          testId="accounts-no-campaign-notice"
          label="Set up first"
          title="Connect an account to a UGC Deal, not to nothing."
          detail="A UGC Deal is where your posts go. Make one first, then connect: the account joins it automatically and you can post straight away."
          action={{ href: "/campaigns", label: "Set up a UGC Deal" }}
        />
      )}

      {/* ⛳ A deal that was boosted before boosted posting ended (owner
          2026-10-21: "Convert + in-app prompt"). No second Connect menu here
          (review UI-3): the header above already has one, and the notice
          links to the converted deal, whose own Connect cards bind to it. */}
      {boostEndedDeals.map((deal) => (
        <BoostEndedNotice key={deal.id} dealName={deal.name} dealHref={`/campaigns/${deal.id}`} />
      ))}

      <div
        data-tutorial="accounts-list"
        // TWO columns, never three. The owner reported the three-column grid
        // overflowing: inside `max-w-4xl` a third of the body is ~273px, and
        // the card's footer needs ~400px to hold "Connected <date>" plus the
        // Reconnect + Disconnect pair, so the third column's Disconnect button
        // was cut in half by the modal's right edge. Two columns give each
        // card ~416px, which fits the button pair, a full platform label and a
        // long handle on one line. Padding and type sizes are untouched.
        className="grid grid-cols-1 gap-3 md:grid-cols-2"
      >
        {/* Placeholder card while a freshly-connected account binds. */}
        {connectingPlatform && (
          <Card className="flex h-full flex-col items-center justify-center gap-3 p-8">
            <RippleLoader variant="inline" hideLabel label="Connecting" />
            <p className="text-caption text-themed-muted">
              Connecting{" "}
              {connectingPlatform === "INSTAGRAM"
                ? "Instagram"
                : connectingPlatform === "TIKTOK"
                  ? "TikTok"
                  : connectingPlatform === "FACEBOOK"
                    ? "Facebook"
                    : "YouTube"}{" "}
              account…
            </p>
          </Card>
        )}
        {accounts.length === 0 && !connectingPlatform ? (
          /* The FIRST thing a new creator sees on this surface, so it says
             what connecting buys them rather than only naming the absence. */
          <div className="col-span-full rounded-xl border border-dashed border-themed-strong bg-[var(--surface)] px-6 py-10 text-center">
            <Link2
              className="mx-auto h-5 w-5 text-themed-dim"
              aria-hidden="true"
            />
            <p className="mt-3 text-body-sm font-medium text-themed">
              No accounts connected yet
            </p>
            <p className="mx-auto mt-1.5 max-w-sm text-caption leading-relaxed text-themed-muted">
              Connect Instagram, TikTok, YouTube or Facebook and Ripple can
              schedule and publish to them for you.
            </p>
          </div>
        ) : (
          accounts.map((account, i) => (
            <motion.div
              key={account.id}
              // h-full so the Card's own `h-full` has something to fill:
              // without it a card whose handle wraps to two lines is taller
              // than its neighbour and the row's bottom edges disagree.
              className="h-full"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: i * 0.1 }}
            >
              <Card
                className="flex h-full flex-col p-4"
                data-testid={`account-card-${account.id}`}
              >
                {(() => {
                  const platform = account.platform.toUpperCase();
                  // Was `charAt(0) + slice(1).toLowerCase()`, which rendered
                  // "Tiktok" and "Youtube". Brand casing is not derivable from
                  // the enum, so it comes from the ONE shared map instead of a
                  // seventh local copy — see the header of platform-labels.ts.
                  const label = platformLabel(platform);
                  // Platform IDENTITY, on the platform chart tokens rather
                  // than the ad-hoc mix of utility classes this used to carry.
                  // This is the one non-blue hue on the card and it names
                  // which network the row is, which is the same carve-out
                  // spec §2 grants platform series in charts.
                  //
                  // DO NOT write a wildcard token name inside a comment here.
                  // tailwind.config content globs this file and the scanner
                  // regex-matches class-shaped strings WITHOUT parsing
                  // comments, so a "--chart-<star>" spelled the obvious way
                  // emitted `color: var(--chart-*)` into the built stylesheet.
                  // That is invalid CSS, so PostCSS failed the whole file and
                  // EVERY route in the app 500'd. Vitest never sees Tailwind,
                  // so the suite stayed green through it.
                  const tone =
                    platform === "INSTAGRAM"
                      ? "var(--chart-instagram)"
                      : platform === "YOUTUBE"
                        ? "var(--chart-youtube)"
                        : platform === "FACEBOOK"
                          ? "var(--chart-facebook)"
                          : "var(--text-body)";
                  const glyph =
                    platform === "INSTAGRAM" ? (
                      <Instagram className="h-4 w-4" />
                    ) : platform === "YOUTUBE" ? (
                      <YouTubeIcon className="h-4 w-4" />
                    ) : platform === "FACEBOOK" ? (
                      <FacebookIcon className="h-4 w-4" />
                    ) : platform === "SNAPCHAT" ? (
                      <SnapchatIcon className="h-4 w-4" />
                    ) : (
                      <TikTokIcon className="h-4 w-4" />
                    );
                  // Only POSTS (mediaCount) is reliably populated across
                  // providers — POST_FOR_ME accounts never get follower/
                  // following counts from upstream, so those cards were
                  // removed. mediaCount falls back to the synced PlatformPost
                  // count in /api/accounts. Also show it while a freshly-
                  // connected account is still syncing (mediaCount is null
                  // until the feed scrape lands) so the progress bar is
                  // visible.
                  const hasAnyStat =
                    account.mediaCount !== null ||
                    syncingAccountIds.has(account.id);
                  const handle = formatHandle(
                    account.username || account.platformUserId,
                  );
                  const canRename =
                    platform === "TIKTOK" && account.provider === "POST_FOR_ME";
                  const tracking = isTrackingOnly(account);
                  return (
                    <>
                      {/* ONE identity block. This card used to carry TWO: a
                          48px platform chip in its own header row, and then an
                          avatar + name + handle block underneath it, both
                          saying "this is an Instagram account called X". The
                          avatar wins; the platform rides as a small glyph on
                          the label line beside its name. */}
                      {/* `flex-wrap` + a floor on the identity block: when the
                          card is too narrow for a readable handle AND the
                          status badge side by side, the badge drops to its own
                          line (right-aligned by `ml-auto`) instead of
                          squeezing the handle down to "@writi…". This is what
                          the owner meant by "stack them or give the badge less
                          room" — no extra padding, no bigger type. */}
                      <div className="flex flex-wrap items-start gap-3">
                        {account.profilePictureUrl &&
                        !brokenAvatarIds.has(account.id) ? (
                          // `object-cover` (not contain): an avatar frame is a
                          // face crop everywhere else in this app and in every
                          // reference product, and at 36px a contained wordmark
                          // is a ~10px-tall strip — unreadable either way, so
                          // letterboxing every non-square source buys nothing
                          // and makes real photos look broken. `overflow-hidden`
                          // makes the clip structural rather than relying on
                          // border-radius alone.
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={account.profilePictureUrl}
                            alt={account.displayName ?? account.username}
                            onError={() =>
                              setBrokenAvatarIds((prev) =>
                                prev.has(account.id)
                                  ? prev
                                  : new Set(prev).add(account.id),
                              )
                            }
                            className="h-9 w-9 shrink-0 overflow-hidden rounded-full border border-themed object-cover"
                          />
                        ) : (
                          <div
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-themed bg-[var(--surface-secondary)]"
                            style={{ color: tone }}
                          >
                            {glyph}
                          </div>
                        )}

                        {/* Content-sized, not a fixed floor: a short handle
                            keeps its badge on the same line, and only a long
                            one wraps the badge under it. */}
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-1">
                            {/* ONE line with an ellipsis. `break-all` split
                                real handles mid-word ("@writi" / "ngwi…"),
                                which is harder to read than a clean
                                truncation. The two-column grid above is what
                                makes one line enough: at ~416px a card shows
                                "@writingwitheason" whole. `title` keeps the
                                full string reachable on the rare handle that
                                still needs to truncate. */}
                            <h3
                              className="truncate text-body-sm font-medium text-themed"
                              title={account.displayName || handle}
                            >
                              {account.displayName || handle}
                            </h3>
                            {canRename && (
                              <button
                                type="button"
                                onClick={() => handleRenameTikTok(account)}
                                title="Edit @handle (Post for Me only gives us the display name)"
                                aria-label="Edit handle"
                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
                              >
                                <Pencil className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                          <p className="mt-0.5 flex items-center gap-1.5 truncate text-label text-themed-muted">
                            <span
                              className="inline-flex shrink-0 [&_svg]:h-3 [&_svg]:w-3"
                              style={{ color: tone }}
                              aria-hidden="true"
                            >
                              {glyph}
                            </span>
                            <span className="truncate">
                              {account.displayName ? handle : label}
                            </span>
                          </p>
                        </div>

                        {/* ONE predicate for the badge AND the footer button.
                            They used to disagree, so a card could show a green
                            "Active" badge and a blue "Reconnect" button at the
                            same time. Reported 2026-08-20. Any future reason to
                            reconnect belongs in shouldShowReconnectButton,
                            where both halves read it. */}
                        <div className="ml-auto flex shrink-0 flex-col items-end gap-1">
                          {/* Added by username: never expired, never
                              Reconnect, never "Active" (it cannot post). */}
                          {tracking && <TrackingOnlyBadge />}
                          {shouldShowReconnectButton(account) && (
                            /* The pulse is gone: a badge that throbs is
                               decoration, and the word plus the danger plate
                               already say it. */
                            <Badge
                              variant={
                                account.tokenExpired ? "destructive" : "warning"
                              }
                            >
                              <ShieldAlert aria-hidden="true" />
                              {/* POST_FOR_ME accounts: PFM auto-refreshes the
                                  underlying OAuth token transparently, so this
                                  flag (needsReauthAt, health-sweep #40) is
                                  NEVER an actual token expiry — it's a dead
                                  refresh token, revoked permission, or
                                  invalidated session. "Token Expired" was
                                  misleading (and gave the creator no
                                  explanation of what to do); name the actual
                                  state instead. Direct-provider accounts still
                                  show the literal, accurate "Token Expired"
                                  for a real tokenExpiresAt-based expiry. */}
                              {account.tokenExpired
                                ? reconnectBadgeLabel(account.provider)
                                : /* Reason 2 (TikTok Business rail): the
                                     credential is FINE and the account is not
                                     in trouble, so it must not borrow the
                                     dead-credential wording. Warning, not
                                     danger, and it names the action. */
                                  "Reconnect needed"}
                            </Badge>
                          )}
                          {!isPartnerManagedAccount(account) &&
                            !tracking &&
                            !shouldShowReconnectButton(account) &&
                            account.tokenExpiresInDays !== null &&
                            account.tokenExpiresInDays < 7 &&
                            // TikTok's 24h and YouTube's 1h tokens always read
                            // as "expires in 0d" (they refresh on demand) —
                            // only show the warning badge for platforms with
                            // multi-day token windows.
                            !SHORT_LIVED_TOKEN_PLATFORMS.has(
                              account.platform.toUpperCase(),
                            ) && (
                              <Badge variant="warning">
                                Expires in {account.tokenExpiresInDays}d
                              </Badge>
                            )}
                          {!isPartnerManagedAccount(account) &&
                            !tracking &&
                            !shouldShowReconnectButton(account) &&
                            (account.tokenExpiresInDays === null ||
                              account.tokenExpiresInDays >= 7 ||
                              SHORT_LIVED_TOKEN_PLATFORMS.has(
                                account.platform.toUpperCase(),
                              )) && (
                              <Badge variant="success">Active</Badge>
                            )}
                        </div>
                      </div>

                      {hasAnyStat && (
                        <div className="mt-3 flex items-center justify-between gap-3 rounded-md border border-themed bg-[var(--surface-secondary)] px-3 py-2">
                          <span className="text-label text-themed-muted">
                            {syncingAccountIds.has(account.id)
                              ? "Syncing…"
                              : "Posts"}
                          </span>
                          {syncingAccountIds.has(account.id) ? (
                            <div className="h-1 w-24 overflow-hidden rounded-full bg-[var(--surface-hover)]">
                              <div
                                className="h-full rounded-full bg-[var(--color-primary)] transition-[width] duration-500 ease-out"
                                style={{
                                  width: `${feedPollProgressPct({
                                    attempt: syncAttempt,
                                    maxAttempts: CONNECT_PHASE2_MAX_ATTEMPTS,
                                  })}%`,
                                }}
                              />
                            </div>
                          ) : (
                            <span className="text-mono-data text-themed">
                              {formatCompactNumber(account.mediaCount ?? 0)}
                            </span>
                          )}
                        </div>
                      )}

                      {platform === "INSTAGRAM" && account.fbPageName && (
                        <p className="mt-2 text-label text-themed-dim">
                          Linked to FB Page: {account.fbPageName}
                        </p>
                      )}

                      {/* The card footer carries the Log in button. */}
                      {tracking && <TrackingOnlyNote className="mt-3" />}
                    </>
                  );
                })()}

                {/* Campaign selector */}
                <div className="mt-3">
                  <label className="mb-1.5 flex items-center gap-1.5 text-label text-themed-muted">
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    UGC Deal
                  </label>
                  {/* Partner handles are admin-bound: the Ripple team decides
                      which UGC Deal they post for, so the creator gets the
                      fact, not a picker that cannot be honoured. */}
                  {isPartnerManagedAccount(account) ? (
                    <p className="text-body-sm text-themed">
                      {account.campaign?.name ?? "Assigned by the Ripple team"}
                    </p>
                  ) : (
                    <SelectField
                      aria-label="UGC Deal"
                      value={account.campaignId ?? ""}
                      onValueChange={(v) => handleCampaignChange(account.id, v)}
                      className="h-11 sm:h-9"
                      // Shows only for a bound deal missing from the list
                      // (archived, or the list still loading): its own name,
                      // never "No UGC deal" for a bound account.
                      placeholder={account.campaign?.name ?? "Saved deal (unavailable)"}
                      options={[
                        // "" unbinds: a real choice, not a placeholder.
                        {
                          value: "",
                          label: <DealOptionRow compact campaign={null} />,
                          textValue: NO_DEAL_LABEL,
                        },
                        ...campaigns.map((c) => ({
                          value: c.id,
                          label: <DealOptionRow compact campaign={c} />,
                          textValue: c.name,
                        })),
                      ]}
                    />
                  )}
                </div>


                {/* (hidden: auto-warmup feature disabled in UI — "Auto Warmup"
                    toggle row removed. The autoWarmup field + backend route
                    stay intact. Original JSX preserved below for recovery;
                    restoring also requires un-commenting handleToggleAutoWarmup.)

                <div className={`mt-4 p-3 rounded-lg surface-secondary border border-themed ${!isPro ? "opacity-50" : ""}`}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Link2 className="w-4 h-4 text-themed-muted" />
                      <span className="text-xs font-medium text-themed-muted">Auto Warmup</span>
                      {!isPro ? (
                        <Badge variant="default">Pro</Badge>
                      ) : account.cookieLinked ? (
                        account.cookieExpired ? (
                          <Badge variant="destructive">Expired</Badge>
                        ) : (
                          <Badge variant="success">Linked</Badge>
                        )
                      ) : (
                        <Badge variant="default">Not linked</Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {isPro && account.cookieLinked && !account.cookieExpired && (
                        <Toggle
                          checked={account.autoWarmup}
                          onChange={() => handleToggleAutoWarmup(account.id, account.autoWarmup)}
                          ariaLabel="Auto Warmup"
                          tone="emerald"
                          size="sm"
                        />
                      )}
                    </div>
                  </div>
                </div>
                */}

                {/* Warmup Proxy row — hidden for now; managed proxy pool is deferred.
                    Re-enable when BYO/auto-assigned proxies ship.
                <div className={`mt-3 p-3 rounded-lg surface-secondary border border-themed ${!isPro ? "opacity-50" : ""}`}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Globe className="w-4 h-4 text-themed-muted" />
                      <span className="text-xs font-medium text-themed-muted">Warmup Proxy</span>
                      {!isPro ? (
                        <Badge variant="default">Pro</Badge>
                      ) : account.hasProxy ? (
                        <Badge variant="success">Configured</Badge>
                      ) : (
                        <Badge variant="default">Not set</Badge>
                      )}
                    </div>
                    {isPro && (
                      <button
                        onClick={() => setProxyAccount(account)}
                        className="text-xs font-medium text-themed-muted hover:text-themed underline decoration-dotted underline-offset-2"
                      >
                        {account.hasProxy ? "Edit" : "Set up"}
                      </button>
                    )}
                  </div>
                </div>
                */}

                {account.needsTikTokBusinessReconnect && (
                  /* The banner and the dashboard both send creators HERE to
                     reconnect, so the reason has to be readable on the card
                     itself. Per account, never blanket.

                     ABOVE the footer, at the card's full width — inside the
                     footer's button row it collapsed into a ~170px column of
                     one-word lines next to the buttons. */
                  <TikTokBusinessReconnectNotice
                    className="mt-4"
                    handles={[account.username]}
                    /* No action of its own. `shouldShowReconnectButton` now
                       covers this account, so the card's Reconnect button is
                       the one control — and it is the one that carries
                       `account.campaignId`. The notice's own link launched a
                       connect with NO campaign, which is how a reconnect
                       silently detached an account from its UGC deal. */
                    hideAction
                  />
                )}
                <div className="mt-4 flex flex-col gap-2 border-t border-themed pt-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
                  <span className="min-w-0 truncate text-label text-themed-dim">
                    {isTrackingOnly(account) ? "Added" : "Connected"}{" "}
                    {format(new Date(account.createdAt), "MMM d")}
                  </span>
                  {/* Reconnect and Disconnect, not one OR the other.
                      This used to be a strict ternary, so an account flagged
                      for reconnect rendered NO disconnect button — and under
                      the Post for Me cutover that is every stored account.
                      Disconnect is sometimes the ONLY remedy: rename your
                      handle before reconnecting and the stale row keeps the
                      campaign (findSupersededAccounts matches on the
                      normalized handle, so it never retires it), the new row
                      gets none, and assigning it 409s with "Disconnect it
                      first" — an instruction the UI did not let you follow.
                      Healthy accounts are unchanged: they show Disconnect
                      alone, exactly as before. */}
                  {/* Nothing here is the creator's to do on a partner handle:
                      they hold no credential to reconnect, and cannot detach
                      what an admin attached. */}
                  {!isPartnerManagedAccount(account) && (
                  <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                    {shouldShowReconnectButton(account) && (
                      /* The one filled accent a card ever shows, and only when
                         the account genuinely needs the creator to act. */
                      <Button
                        size="sm"
                        className="w-full shrink-0 sm:w-auto"
                        onClick={() => {
                          // Carry the account's OWN campaign, so the
                          // reconnected row lands back on it instead of
                          // orphaned.
                          connectCampaignIdRef.current = account.campaignId;
                          startConnect(
                            account.platform.toLowerCase() as
                              | "instagram"
                              | "tiktok"
                              | "youtube"
                              | "facebook",
                          );
                        }}
                      >
                        <RefreshCw className="w-4 h-4 mr-1.5" />
                        Reconnect
                      </Button>
                    )}
                    {isTrackingOnly(account) && (
                      /* The normal connect flow for this platform, carrying
                         the account's UGC deal like Reconnect does. Once the
                         student logs in, the login row takes over this card. */
                      <Button
                        size="sm"
                        className="w-full shrink-0 sm:w-auto"
                        onClick={() => {
                          connectCampaignIdRef.current = account.campaignId;
                          startConnect(
                            account.platform.toLowerCase() as
                              | "instagram"
                              | "tiktok"
                              | "youtube",
                          );
                        }}
                      >
                        <LogIn className="w-4 h-4 mr-1.5" />
                        Log in
                      </Button>
                    )}
                    {/* Destructive, but not loud: a ghost plate with danger
                        ink rather than a second filled button competing with
                        Reconnect (spec §6). The colour is an inline style so
                        it beats `glass-button`'s own `text-themed` rule
                        deterministically instead of by stylesheet order. */}
                    <Button
                      variant="secondary"
                      size="sm"
                      style={{ color: "var(--color-danger)" }}
                      className="w-full shrink-0 sm:w-auto"
                      onClick={() =>
                        handleDelete(account.id, isTrackingOnly(account))
                      }
                      isLoading={isDeleting === account.id}
                    >
                      <Trash2 className="w-4 h-4 mr-1.5" />
                      {isTrackingOnly(account) ? "Remove" : "Disconnect"}
                    </Button>
                  </div>
                  )}
                </div>
              </Card>
            </motion.div>
          ))
        )}
      </div>

      {/* Warmed-up-account warning — shown before every IG/TikTok/YouTube
          connect-initiation (header buttons + per-card Reconnect). */}
      <ConnectWarmupWarningModal {...connectWarningProps} />

      {/* ProxyConfigModal was deleted in the Tier B warmup-strip cleanup — its
          only purpose was configuring a proxy for the (now-deleted) browser
          engagement bot. The "Warmup Proxy" row above and this mount were
          both already commented out with no live trigger. */}
    </div>
  );
}
