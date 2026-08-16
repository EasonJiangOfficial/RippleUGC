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
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Badge } from "@/components/ui/Badge";
import { motion } from "framer-motion";
import { Instagram, Trash2, ShieldAlert, RefreshCw, FolderOpen, Link2, Pencil, ChevronDown } from "lucide-react";
import { FacebookIcon, TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/shadcn/dropdown-menu";
import { BatchLinkCookiesModal } from "@/components/engagement/BatchLinkCookiesModal";
import { format } from "date-fns";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
// (hidden: auto-warmup feature disabled in UI — Auto Warmup toggle row removed)
// import { Toggle } from "@/components/ui/Toggle";

import {
  isPopupDefinitelyOpen,
  launchOAuthWithPopupFallback,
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
import { BOOSTED_EMPTY_ACCOUNTS_COPY } from "@/lib/creator/partner-call";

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

const PFM_FAILURE_PLATFORM_LABELS: Record<string, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  facebook: "Facebook",
};

function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000_000) {
    return `${(value / 1_000_000_000).toFixed(value % 1_000_000_000 === 0 ? 0 : 1)}B`;
  }
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value % 1_000 === 0 ? 0 : 1)}K`;
  }
  return String(value);
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  /** Absent on stale payloads → treated as not boosted. */
  fulfilment?: "NORMAL" | "BOOSTED" | null;
}

interface ConnectedAccount {
  id: string;
  platform: string;
  username: string;
  platformUserId: string;
  provider: "META_DIRECT" | "TIKTOK_DIRECT" | "YOUTUBE_DIRECT" | "POST_FOR_ME" | "PARTNER";
  /** Server-authored: provider === "PARTNER". Never derived from accessToken. */
  partnerManaged?: boolean;
  tokenExpiresAt: string | null;
  createdAt: string;
  tokenExpired: boolean;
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
function isPartnerManagedAccount(account: { provider?: string }): boolean {
  return account.provider === "PARTNER";
}

export function shouldShowReconnectButton(
  account: Pick<ConnectedAccount, "tokenExpired"> &
    Partial<Pick<ConnectedAccount, "provider">>,
): boolean {
  if (isPartnerManagedAccount(account)) return false;
  return account.tokenExpired;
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
  const [showBatchLink, setShowBatchLink] = useState(false);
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
  const allCampaignsBoosted =
    campaigns.length > 0 &&
    campaigns.every((c) => c.fulfilment === "BOOSTED");

  // Connect-flow UI state. connectingPlatform → a placeholder card with a
  // spinner while the account binds; syncingAccountIds → a loading bar on
  // each account's post count while its feed scrapes.
  const [connectingPlatform, setConnectingPlatform] = useState<
    "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK" | null
  >(null);
  const [syncingAccountIds, setSyncingAccountIds] = useState<Set<string>>(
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
  const clearConnectTimers = useCallback(() => {
    const { interval, timeouts } = connectTimersRef.current;
    if (interval !== null) window.clearInterval(interval);
    for (const t of timeouts) window.clearTimeout(t);
    connectTimersRef.current = { interval: null, timeouts: [] };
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

    // Independent of the success/error chain below: the connect succeeded but the
    // account was recycled from a previous (non-paying) RippleUGC account, so the
    // fresh trial was revoked. Surfaced alongside the "connected!" toast.
    if (searchParams.get("notice") === "trial_recycled") {
      toast.error(
        "This account was used on a previous RippleUGC account, so your free trial doesn't carry over. You're on the Free plan. Upgrade anytime to unlock Pro/Max.",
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
      const label = platform
        ? (PFM_FAILURE_PLATFORM_LABELS[platform] ?? "Account")
        : "Account";
      toast.error(`${label} connection failed: ${pfmFailureCopy(platform, detail)}`);
    } else if (success === "instagram") {
      toast.success("Instagram connected successfully!");
    } else if (success === "tiktok") {
      toast.success("TikTok connected successfully!");
    } else if (success === "youtube") {
      toast.success("YouTube connected successfully!");
    } else if (success === "facebook") {
      toast.success("Facebook connected successfully!");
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
    const platformLabel: Record<string, string> = {
      instagram: "Instagram",
      tiktok: "TikTok",
      youtube: "YouTube",
      facebook: "Facebook",
    };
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

      const label = platformLabel[payload.platform as string] ?? "Account";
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
        const explanation =
          reason === "post_for_me_failed"
            ? pfmFailureCopy(payload.platform ?? null, detail)
            : reason
              ? (reasonText[reason] ?? reason)
              : "unknown error";
        toast.error(`${label} connection failed: ${explanation}`);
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
        setAccounts(data);
        return data;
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
    const launch = launchOAuthWithPopupFallback(
      connectCampaignId
        ? `/api/oauth/${platform}?campaignId=${encodeURIComponent(connectCampaignId)}`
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

    // Watchdog 1: when the popup closes, give the signal a grace window to
    // arrive; if it doesn't, force the poll.
    if (popup) {
      const iv = window.setInterval(() => {
        let closed = false;
        try {
          closed = popup.closed;
        } catch {
          closed = false;
        }
        if (!closed) return;
        window.clearInterval(iv);
        const t = window.setTimeout(() => {
          if (!pollingActiveRef.current && oauthPendingRef.current) {
            oauthPendingRef.current = false;
            void runConnectPolling(platform);
          }
        }, CONNECT_POPUP_CLOSED_GRACE_MS);
        connectTimersRef.current.timeouts.push(t);
      }, 1000);
      connectTimersRef.current.interval = iv;
      // Safety: stop watching the popup after 10 min even if it never closes.
      const safety = window.setTimeout(
        () => window.clearInterval(iv),
        10 * 60 * 1000,
      );
      connectTimersRef.current.timeouts.push(safety);
    }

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
        // brand-new id (e.g. reconnect of an existing row).
        newId =
          fresh?.id ??
          data.find((a) => a.platform.toUpperCase() === P)?.id ??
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
        toast.success("Campaign assignment updated");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to update campaign");
      }
    } catch {
      toast.error("Failed to update campaign");
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Are you sure you want to disconnect this account?")) return;
    setIsDeleting(id);
    try {
      const res = await fetch(`/api/accounts/${id}`, { method: "DELETE" });
      if (res.ok) {
        setAccounts((prev) => prev.filter((a) => a.id !== id));
        toast.success("Account disconnected");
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
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div
        className={`flex flex-col gap-4 sm:flex-row sm:items-center ${
          hideHeading ? "sm:justify-start" : "sm:justify-between"
        }`}
      >
        {!hideHeading && (
          <div>
            <h1 className="text-2xl font-bold text-themed">
              Connected Accounts
            </h1>
            <p className="mt-2 text-themed-muted">
              Manage your connected social channels and schedule posts.
            </p>
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          {/* (hidden: auto-warmup feature disabled in UI — "Link Accounts to
              Auto Warmup" CTA + its Pro-gate toast removed. The
              BatchLinkCookiesModal stays mounted below but is now unreachable
              since this was its only trigger.)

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
              micro mono caps eyebrow (a quiet, non-interactive label — caps
              are legal here and only here); the select is a control, so it is
              sentence case at 36px height with a 1px load-bearing border and
              radius 0. No pill, no fill. */}
          {campaigns.length > 0 && !allCampaignsBoosted && (
            <label className="flex items-center gap-2">
              <span className="text-micro font-mono uppercase text-themed-muted">
                Posts go to
              </span>
              <select
                data-testid="connect-campaign-target"
                aria-label="Campaign the next connected account joins"
                value={connectCampaignId ?? ""}
                onChange={(e) => setConnectCampaignId(e.target.value)}
                className="h-9 max-w-[12rem] rounded-none border border-themed bg-transparent px-2 text-sm text-themed focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]"
              >
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                {/* Last, not first: binding is the outcome that works, so the
                    deliberate account-level connect must be a choice the
                    creator scrolls to rather than the one they land on. */}
                <option value="">No campaign</option>
              </select>
            </label>
          )}
          {!allCampaignsBoosted && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="connect-account-trigger"
                className="group/connect inline-flex items-center gap-2 rounded-xl border border-themed px-4 py-2 text-sm font-medium text-themed transition-colors hover:bg-black/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] data-[state=open]:bg-black/10 dark:hover:bg-white/5 dark:data-[state=open]:bg-white/10"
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
              className="w-48 surface-card border-themed text-themed"
            >
              <DropdownMenuItem
                data-tutorial="connect-instagram"
                className="gap-2"
                onSelect={() => startConnect("instagram")}
              >
                <Instagram className="h-4 w-4 text-instagram" />
                Instagram
              </DropdownMenuItem>
              <DropdownMenuItem
                data-tutorial="connect-tiktok"
                className="gap-2"
                onSelect={() => startConnect("tiktok")}
              >
                <TikTokIcon className="h-4 w-4" />
                TikTok
              </DropdownMenuItem>
              <DropdownMenuItem
                data-tutorial="connect-youtube"
                className="gap-2"
                onSelect={() => startConnect("youtube")}
              >
                <YouTubeIcon className="h-4 w-4" />
                YouTube
              </DropdownMenuItem>
              <DropdownMenuItem
                data-tutorial="connect-facebook"
                className="gap-2"
                onSelect={() => startConnect("facebook")}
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
          title="Connect an account to a campaign, not to nothing."
          detail="A campaign is where your posts go. Make one first, then connect: the account joins it automatically and you can post straight away."
          action={{ href: "/campaigns", label: "Set up a campaign" }}
        />
      )}

      <div data-tutorial="accounts-list" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {/* Placeholder card while a freshly-connected account binds. */}
        {connectingPlatform && (
          <GlassCard className="h-full flex flex-col items-center justify-center py-12 gap-3">
            <Spinner size="md" />
            <p className="text-sm text-themed-muted">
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
          </GlassCard>
        )}
        {accounts.length === 0 && !connectingPlatform ? (
          <div className="col-span-full py-12 text-center text-themed-dim border border-dashed border-themed rounded-2xl glass-panel">
            {allCampaignsBoosted ? (
              <p data-testid="boosted-accounts-empty">{BOOSTED_EMPTY_ACCOUNTS_COPY}</p>
            ) : (
              <p>No accounts connected yet. Connect an account to get started.</p>
            )}
          </div>
        ) : (
          accounts.map((account, i) => (
            <motion.div
              key={account.id}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: i * 0.1 }}
            >
              <GlassCard
                className="h-full flex flex-col pt-8"
                data-testid={`account-card-${account.id}`}
              >
                <div className="flex justify-between items-start mb-4">
                  {(() => {
                    const platform = account.platform.toUpperCase();
                    const tone =
                      platform === "INSTAGRAM"
                        ? "text-instagram"
                        : platform === "YOUTUBE"
                          ? "text-[var(--chart-youtube)]"
                          : platform === "FACEBOOK"
                            ? "text-[var(--chart-facebook)]"
                            : "text-themed";
                    return (
                      <div className={`p-3 rounded-xl surface-secondary border border-themed ${tone}`}>
                        {platform === "INSTAGRAM" ? (
                          <Instagram className="h-6 w-6" />
                        ) : platform === "YOUTUBE" ? (
                          <YouTubeIcon className="h-6 w-6" />
                        ) : platform === "FACEBOOK" ? (
                          <FacebookIcon className="h-6 w-6" />
                        ) : (
                          <svg className="h-6 w-6 fill-current" viewBox="0 0 448 512" xmlns="http://www.w3.org/2000/svg">
                            <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
                          </svg>
                        )}
                      </div>
                    );
                  })()}

                  <div className="flex flex-col items-end gap-1">
                    {isPartnerManagedAccount(account) && (
                      <Badge variant="default">Managed by the Ripple team</Badge>
                    )}
                    {!isPartnerManagedAccount(account) && account.tokenExpired && (
                      <Badge variant="error" className="animate-pulse">
                        <ShieldAlert className="w-3 h-3 mr-1" />
                        {/* POST_FOR_ME accounts: PFM auto-refreshes the
                            underlying OAuth token transparently, so this flag
                            (needsReauthAt, health-sweep #40) is NEVER an
                            actual token expiry — it's a dead refresh token,
                            revoked permission, or invalidated session. "Token
                            Expired" was misleading (and gave the creator no
                            explanation of what to do); name the actual state
                            instead. Direct-provider accounts still show the
                            literal, accurate "Token Expired" for a real
                            tokenExpiresAt-based expiry. */}
                        {reconnectBadgeLabel(account.provider)}
                      </Badge>
                    )}
                    {!isPartnerManagedAccount(account) &&
                      !account.tokenExpired &&
                      account.tokenExpiresInDays !== null &&
                      account.tokenExpiresInDays < 7 &&
                      // TikTok's 24h tokens always read as "expires in 0d" — only show
                      // the warning badge for platforms with multi-day token windows.
                      account.platform.toUpperCase() !== "TIKTOK" && (
                        <Badge variant="warning">
                          Expires in {account.tokenExpiresInDays}d
                        </Badge>
                      )}
                    {!isPartnerManagedAccount(account) &&
                      !account.tokenExpired &&
                      (account.tokenExpiresInDays === null ||
                        account.tokenExpiresInDays >= 7 ||
                        account.platform.toUpperCase() === "TIKTOK") && (
                        <Badge variant="success">Active</Badge>
                      )}
                  </div>
                </div>

                <div className="flex-1">
                  {(() => {
                    const platform = account.platform.toUpperCase();
                    // Show the rich profile layout (avatar + display name +
                    // @handle + stat grid) for any platform that returns
                    // profile info — currently Instagram and TikTok. YouTube
                    // gets the simple fallback for now.
                    const hasRichProfile =
                      platform === "INSTAGRAM" || platform === "TIKTOK";
                    // Only POSTS (mediaCount) is reliably populated across
                    // providers — POST_FOR_ME accounts never get follower/
                    // following counts from upstream, so those cards were
                    // removed. mediaCount falls back to the synced
                    // PlatformPost count in /api/accounts. Also show the card
                    // while a freshly-connected account is still syncing (its
                    // mediaCount is null until the feed scrape lands) so the
                    // "Syncing…" progress bar is visible.
                    const hasAnyStat =
                      account.mediaCount !== null ||
                      syncingAccountIds.has(account.id);
                    const platformLabel =
                      platform.charAt(0) + platform.slice(1).toLowerCase();
                    const fallbackIcon =
                      platform === "INSTAGRAM" ? (
                        <Instagram className="w-6 h-6 text-themed-dim" />
                      ) : platform === "TIKTOK" ? (
                        <svg
                          className="w-6 h-6 fill-current text-themed-dim"
                          viewBox="0 0 448 512"
                          xmlns="http://www.w3.org/2000/svg"
                        >
                          <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
                        </svg>
                      ) : (
                        <YouTubeIcon className="w-6 h-6 text-themed-dim" />
                      );
                    if (!hasRichProfile) {
                      return (
                        <>
                          <div className="flex items-center gap-2">
                            <h3 className="text-xl font-bold text-themed">
                              @{account.username || account.platformUserId}
                            </h3>
                            {platform === "TIKTOK" &&
                              account.provider === "POST_FOR_ME" && (
                                <button
                                  type="button"
                                  onClick={() => handleRenameTikTok(account)}
                                  title="Edit @handle (Post for Me only gives us the display name)"
                                  className="p-1 rounded text-themed-dim hover:text-themed hover:bg-black/5 dark:hover:bg-white/5"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              )}
                          </div>
                          <p className="text-sm text-themed-muted mt-1">
                            {platformLabel}
                          </p>
                        </>
                      );
                    }
                    return (
                      <>
                        <div className="flex items-center gap-3 mb-3">
                          {account.profilePictureUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={account.profilePictureUrl}
                              alt={account.displayName ?? account.username}
                              className="w-12 h-12 rounded-full object-cover border border-themed"
                            />
                          ) : (
                            <div className="w-12 h-12 rounded-full surface-secondary border border-themed flex items-center justify-center">
                              {fallbackIcon}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            {account.displayName && (
                              <h3 className="text-base font-semibold text-themed truncate">
                                {account.displayName}
                              </h3>
                            )}
                            <div className="flex items-center gap-1">
                              <p className="text-sm text-themed-muted truncate">
                                @{account.username || account.platformUserId}
                              </p>
                              {platform === "TIKTOK" &&
                                account.provider === "POST_FOR_ME" && (
                                  <button
                                    type="button"
                                    onClick={() => handleRenameTikTok(account)}
                                    title="Edit @handle (Post for Me only gives us the display name)"
                                    className="p-0.5 rounded text-themed-dim hover:text-themed hover:bg-black/5 dark:hover:bg-white/5"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                )}
                            </div>
                          </div>
                        </div>

                        {hasAnyStat && (
                          <div className="mb-3 text-center">
                            <div className="p-2 rounded-lg surface-secondary border border-themed">
                              {syncingAccountIds.has(account.id) ? (
                                <div className="h-5 flex items-center justify-center">
                                  <div className="w-full h-1 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                                    <div
                                      className="h-full bg-blue-500 rounded-full transition-[width] duration-500 ease-out"
                                      style={{
                                        width: `${feedPollProgressPct({
                                          attempt: syncAttempt,
                                          maxAttempts: CONNECT_PHASE2_MAX_ATTEMPTS,
                                        })}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                              ) : (
                                <div className="text-sm font-bold text-themed">
                                  {formatCompactNumber(account.mediaCount ?? 0)}
                                </div>
                              )}
                              <div className="text-[10px] text-themed-dim uppercase tracking-wider">
                                {syncingAccountIds.has(account.id) ? "Syncing…" : "Posts"}
                              </div>
                            </div>
                          </div>
                        )}

                        {platform === "INSTAGRAM" && account.fbPageName && (
                          <p className="text-xs text-themed-dim mb-2">
                            Linked to FB Page: {account.fbPageName}
                          </p>
                        )}
                      </>
                    );
                  })()}
                </div>

                {/* Campaign selector — partner handles are admin-bound. */}
                <div className="mt-4 p-3 rounded-lg surface-secondary border border-themed">
                  <div className="flex items-center gap-2 mb-2">
                    <FolderOpen className="w-4 h-4 text-themed-muted" />
                    <span className="text-xs font-medium text-themed-muted">Campaign</span>
                  </div>
                  {isPartnerManagedAccount(account) ? (
                    <p className="text-sm text-themed">
                      {account.campaign?.name ?? "Assigned by the Ripple team"}
                    </p>
                  ) : (
                    <select
                      value={account.campaignId ?? ""}
                      onChange={(e) => handleCampaignChange(account.id, e.target.value)}
                      className="w-full h-8 px-2 text-sm rounded-md surface-secondary border border-themed text-themed focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
                    >
                      <option value="">No campaign</option>
                      {campaigns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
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
                        <Badge variant="default" className="text-[10px] px-1.5 py-0 h-4">Pro</Badge>
                      ) : account.cookieLinked ? (
                        account.cookieExpired ? (
                          <Badge variant="error" className="text-[10px] px-1.5 py-0 h-4">Expired</Badge>
                        ) : (
                          <Badge variant="success" className="text-[10px] px-1.5 py-0 h-4">Linked</Badge>
                        )
                      ) : (
                        <Badge variant="default" className="text-[10px] px-1.5 py-0 h-4">Not linked</Badge>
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
                        <Badge variant="default" className="text-[10px] px-1.5 py-0 h-4">Pro</Badge>
                      ) : account.hasProxy ? (
                        <Badge variant="success" className="text-[10px] px-1.5 py-0 h-4">Configured</Badge>
                      ) : (
                        <Badge variant="default" className="text-[10px] px-1.5 py-0 h-4">Not set</Badge>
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

                <div className="mt-4 pt-4 border-t border-themed flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2 sm:gap-3">
                  <span className="text-xs text-themed-dim truncate min-w-0">
                    Connected {format(new Date(account.createdAt), "MMM d")}
                  </span>
                  {!isPartnerManagedAccount(account) &&
                    (shouldShowReconnectButton(account) ? (
                    <Button
                      size="sm"
                      className="h-8 px-3 shrink-0 w-full sm:w-auto"
                      onClick={() =>
                        startConnect(
                          account.platform.toLowerCase() as
                            | "instagram"
                            | "tiktok"
                            | "youtube"
                            | "facebook",
                        )
                      }
                    >
                      <RefreshCw className="w-4 h-4 mr-1.5" />
                      Reconnect
                    </Button>
                  ) : (
                    <Button
                      variant="danger"
                      size="sm"
                      className="h-8 px-3 shrink-0 w-full sm:w-auto"
                      onClick={() => handleDelete(account.id)}
                      isLoading={isDeleting === account.id}
                    >
                      <Trash2 className="w-4 h-4 mr-1.5" />
                      Disconnect
                    </Button>
                  ))}
                </div>
              </GlassCard>
            </motion.div>
          ))
        )}
      </div>

      {showBatchLink && (
        <BatchLinkCookiesModal
          accounts={accounts.map((a) => ({
            id: a.id,
            platform: a.platform,
            platformUserId: a.platformUserId,
            username: a.username,
            cookieLinked: a.cookieLinked,
            cookieExpired: a.cookieExpired,
            cookieExpiresInDays: a.cookieExpiresInDays,
          }))}
          onClose={() => setShowBatchLink(false)}
          onSuccess={() => fetchAccounts(abortControllerRef.current?.signal)}
        />
      )}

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
