"use client";

/**
 * Step 5 — Connect accounts (JOIN wizard, INLINE connect).
 *
 * The join wizard commits NOTHING until Finish (no campaign row exists during
 * the wizard), so this step connects accounts at the ACCOUNT LEVEL — the exact
 * machinery /accounts uses: `launchOAuthWithPopupFallback` against
 * /api/oauth/<platform> with NO campaignId. The just-connected account lands
 * ORPHANED; the finish-commit then attaches it to the freshly-created replica
 * (server-side, via the shared decideCampaignAttach safety line).
 *
 * MOBILE / POPUP-BLOCKED ROUND-TRIP: the OAuth flow is a same-tab redirect on
 * mobile, and a popup-blocked desktop connect ALSO falls back to same-tab
 * (#897). Both UNLOAD this page, so before launching we ask the parent to
 * persist wizard state (`onPersistBeforeRedirect`), and pass a validated
 * `returnUrl` so the callback lands the creator back on /campaigns/join?master=
 * — the parent restores step 5 + edits + connected-platform state from
 * sessionStorage.
 *
 * WHAT THIS STEP SHOWS, AND WHY (owner report 2026-08: "I tried to add a new
 * campaign and when I got to the connect account section, it loaded accounts
 * from other campaigns for some reason" — four Instagram handles listed under a
 * green "Connected" chip on a campaign that did not exist yet).
 *
 * The list IS the creator's whole /api/accounts list, and that is correct: a
 * creator genuinely needs to choose which of their existing accounts a new
 * campaign posts from, and scoping the list to "already attached to THIS
 * campaign" would render it empty and useless on the only path that matters (a
 * brand-new replica has no accounts). What was wrong was the LABELLING and the
 * silence: the card implied attachment that had not happened and offered no way
 * to choose, while the finish-commit quietly attached whatever orphan its
 * platform heuristic happened to land on.
 *
 * So the list is now an explicit PICK, with three visually distinct states:
 *   - picked          → "Attaches on finish"; its id rides in the finish body
 *                       as `connectedAccountIds` and the server attaches THAT
 *                       account (re-fetched under a `userId` fence).
 *   - free, unpicked  → "Use here". Owned by the creator, posting for
 *                       nothing, one click from being picked.
 *   - bound elsewhere → "On <campaign>". NOT selectable, because
 *                       attachWizardConnectedAccounts refuses to steal an
 *                       account off another campaign — so offering it would be
 *                       a promise the commit cannot keep.
 * A brand-new campaign therefore starts with NOTHING ticked, which is the
 * truth, and one account per platform can be ticked, matching the server's
 * one-active-account-per-platform-per-campaign rule.
 *
 * Connecting stays OPTIONAL: "Continue" advances with or without any account
 * (identical to the old placeholder step's behaviour). A secondary line makes
 * clear accounts can be managed later from the campaign page.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Share2, Instagram, CheckCircle2 } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Spinner } from "@/components/ui/Spinner";
import {
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";
import {
  useConnectWithWarning,
  type GatedConnectPlatform,
} from "@/lib/hooks/useConnectWithWarning";
import { launchOAuthWithPopupFallback, watchPopupClosed } from "@/lib/oauth-popup";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
} from "@/components/onboarding/WizardChrome";

type WizardPlatform = "instagram" | "tiktok" | "youtube" | "facebook";

interface AccountRow {
  readonly id: string;
  readonly platform: string;
  readonly username: string;
  /**
   * The campaign this account ALREADY posts for, or null when it is free.
   * Load-bearing: the finish-commit will NEVER move an account off another
   * campaign (attachWizardConnectedAccounts' never-steal invariant), so a bound
   * account has to render as unavailable rather than as one of "your accounts
   * for this campaign".
   */
  readonly campaignId: string | null;
  /** That campaign's name, when the payload carried it (else null). */
  readonly campaignName: string | null;
}

const POLL_INTERVAL_MS = 1_500;
const POLL_MAX_ATTEMPTS = 10;
const SPINNER_CAP_MS = 90_000;

/** The platforms this step offers — mirrors the /accounts connect set. */
const PLATFORMS: readonly WizardPlatform[] = [
  "instagram",
  "tiktok",
  "youtube",
  "facebook",
];

/**
 * Narrow the /api/accounts payload down to the fields this step renders,
 * INCLUDING the campaign each account is already bound to. That last field is
 * the whole point: /api/accounts returns the creator's ENTIRE account list, and
 * without `campaignId` this step cannot tell "free, and this campaign can adopt
 * it" apart from "already posting for another campaign" — which is exactly the
 * conflation the owner hit ("it loaded accounts from other campaigns").
 */
function parseAccounts(raw: unknown): readonly AccountRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: AccountRow[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const a = entry as Record<string, unknown>;
    if (
      typeof a.id !== "string" ||
      typeof a.platform !== "string" ||
      typeof a.username !== "string"
    ) {
      continue;
    }
    const campaignId =
      typeof a.campaignId === "string" && a.campaignId !== "" ? a.campaignId : null;
    const campaign = a.campaign as { name?: unknown } | null | undefined;
    const campaignName =
      campaign !== null &&
      typeof campaign === "object" &&
      typeof campaign.name === "string" &&
      campaign.name !== ""
        ? campaign.name
        : null;
    rows.push({
      id: a.id,
      platform: a.platform,
      username: a.username,
      campaignId,
      campaignName,
    });
  }
  return rows;
}

/** Map an OAuth `?error=<code>` return into a creator-facing connect message. */
const CONNECT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  post_for_me_failed:
    "That connection didn't complete. Please try connecting again.",
  wrong_platform:
    "That didn't connect the platform you picked. Choose the right account, then try again.",
  account_in_use:
    "That account is already connected to another RippleUGC account. Disconnect it there first, then connect it here.",
  provider_mismatch:
    "That connection couldn't be completed here. Please try again.",
  session_expired:
    "Your session expired during connect. Log in again, then retry.",
  invalid_state: "That connect link expired. Please try connecting again.",
  instagram_denied: "Instagram authorization was denied.",
  tiktok_denied: "TikTok authorization was denied.",
  youtube_denied: "YouTube authorization was denied.",
  // NON-retryable: the Google account simply has no channel, so the generic
  // "try connecting again" copy would loop the creator forever (D4).
  youtube_no_channel:
    "This Google account has no YouTube channel. Create a channel on YouTube first, then reconnect.",
};

/**
 * Post-For-Me connect-failure copy — platform + detail-slug aware. Mirrors
 * components/accounts/AccountsContent.tsx's `pfmFailureCopy` (same platform/detail → same
 * message; keep both in sync on any future edit). `detail` is the bounded,
 * allow-listed slug PFM's postMessage/storage completion signal carries
 * (never raw upstream text) — see lib/oauth-pfm-return.ts's
 * mapPfmFailureDetail. Available on BOTH channels: the desktop-popup path
 * carries it directly in the signal payload, and the same-tab (mobile /
 * popup-blocked) restore carries it via the `initialErrorPlatform` /
 * `initialErrorDetail` props (the callback route appends `platform=` /
 * `detail=` to the same-tab failure redirect — see
 * app/api/oauth/post-for-me/callback/route.ts). A code/platform/detail
 * combination this function doesn't recognize falls through to the generic
 * CONNECT_ERROR_MESSAGES fallback below.
 */
function pfmFailureCopy(
  platform: string | null | undefined,
  detail: string | null | undefined,
): string {
  if (detail === "cancelled") return "Connection was cancelled.";
  if (detail === "no_valid_accounts") {
    if (platform === "facebook") {
      return "No connectable Facebook Page was found — make sure this Facebook login manages a Facebook Page and grant Page access during login.";
    }
    if (platform === "instagram") {
      return "No professional Instagram account was found — reconnect using an Instagram Business or Creator account, then grant permission during login.";
    }
    if (platform === "tiktok") {
      return "No TikTok account could be linked — please try connecting again.";
    }
    return "No connectable account was found for that login. Please try again.";
  }
  return "That connection didn't complete. Please try connecting again.";
}

function connectErrorMessage(
  code: string | null | undefined,
  platform?: string | null,
  detail?: string | null,
): string | null {
  if (!code) return null;
  // Platform/detail-aware copy only when the caller actually carried them —
  // both the popup signal path and the same-tab initialError restore do; a
  // bare code with neither (e.g. an older/mangled restore) falls through to
  // the generic CONNECT_ERROR_MESSAGES entry below, unchanged.
  if (code === "post_for_me_failed" && (platform || detail)) {
    return pfmFailureCopy(platform ?? null, detail ?? null);
  }
  return (
    CONNECT_ERROR_MESSAGES[code] ??
    "That connection didn't complete. Please try connecting again."
  );
}

/**
 * Map an OAuth `?notice=<code>` return into a NON-BLOCKING warning message —
 * the connect SUCCEEDED, but something the creator should know about happened
 * (a plan downgrade). Unknown / mangled codes resolve to null (ignored
 * gracefully) — a notice is never a fabricated warning. Mirrors the /accounts
 * trial_recycled copy so the wizard never silently hides a downgrade (D2).
 */
const CONNECT_NOTICE_MESSAGES: Readonly<Record<string, string>> = {
  trial_recycled:
    "This account was used on a previous RippleUGC account, so your free trial doesn't carry over — you're on the Free plan. Upgrade anytime to unlock Pro/Max.",
};

function connectNoticeMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  return CONNECT_NOTICE_MESSAGES[code] ?? null;
}

export interface JoinStepConnectProps {
  /** Master id — used to build the validated OAuth return destination. */
  readonly masterId: string;
  /**
   * A platform the creator just connected via a SAME-TAB round-trip
   * (/campaigns/join?...&success=<platform>), passed once on restore so this
   * step can reconcile + refresh and record it. Null in the steady state.
   */
  readonly justConnectedPlatform: WizardPlatform | null;
  /**
   * A one-shot connect-FAILURE code returned via a SAME-TAB round-trip
   * (/campaigns/join?...&error=<code>) — rendered as an inline banner so a
   * mobile / popup-blocked creator sees why the connect failed and can retry
   * WITHOUT being ejected from the wizard. Null in the steady state.
   */
  readonly initialError?: string | null;
  /**
   * The platform slug the SAME-TAB round-trip also carries
   * (/campaigns/join?...&platform=<slug>, post_for_me_failed only) —
   * threaded alongside `initialError`/`initialErrorDetail` into
   * connectErrorMessage so this restore path renders the SAME
   * platform-aware copy (e.g. the Facebook missing-Page explanation) the
   * desktop-popup path already gets, instead of the generic fallback. Null
   * when the return carried no platform hint (or none applies).
   */
  readonly initialErrorPlatform?: string | null;
  /**
   * The bounded, allow-listed detail slug the SAME-TAB round-trip also
   * carries (/campaigns/join?...&detail=<slug>) — see
   * lib/oauth-pfm-return.ts's mapPfmFailureDetail. Null when the return
   * carried no detail hint.
   */
  readonly initialErrorDetail?: string | null;
  /**
   * A one-shot connect-NOTICE code returned via a SAME-TAB round-trip
   * (/campaigns/join?...&notice=<code>) — a plan-downgrade / info notice the
   * creator must see even though the connect SUCCEEDED. Rendered as a
   * non-blocking warning banner (visually distinct from the error banner). Null
   * in the steady state (D2).
   */
  readonly initialNotice?: string | null;
  /** Persist wizard state before a launch that may unload the page. */
  readonly onPersistBeforeRedirect: () => void;
  /** Report a platform the creator has connected (drives finish-time attach). */
  readonly onPlatformConnected: (platform: WizardPlatform) => void;
  /**
   * Accounts the joiner had ticked before an OAuth round-trip unloaded the
   * page, restored from the wizard's sessionStorage snapshot. Empty/absent on a
   * fresh entry.
   */
  readonly initialSelectedAccountIds?: readonly string[];
  /**
   * Report the accounts the joiner has ticked — "post this campaign from
   * these". Sent verbatim as `connectedAccountIds` in the finish-commit body,
   * where the server re-fetches each id under a `userId` fence before attaching
   * (it can never adopt someone else's account, and never steals one that is
   * live on another campaign).
   */
  readonly onSelectedAccountIdsChange: (ids: readonly string[]) => void;
  readonly onNext: () => void;
  readonly onBack: () => void;
}

export function JoinStepConnect({
  masterId,
  justConnectedPlatform,
  initialError,
  initialErrorPlatform,
  initialErrorDetail,
  initialNotice,
  onPersistBeforeRedirect,
  onPlatformConnected,
  initialSelectedAccountIds,
  onSelectedAccountIdsChange,
  onNext,
  onBack,
}: JoinStepConnectProps) {
  const [accounts, setAccounts] = useState<readonly AccountRow[]>([]);
  // The accounts the joiner has TICKED for this campaign. Empty is the honest
  // default: nothing is attached to a campaign that does not exist yet, so an
  // account only becomes "attaches on finish" once the creator says so (or once
  // they connect a brand-new one right here, which auto-ticks below).
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(initialSelectedAccountIds ?? []),
  );
  const [connecting, setConnecting] = useState<WizardPlatform | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(() =>
    connectErrorMessage(initialError, initialErrorPlatform, initialErrorDetail),
  );
  const [noticeMsg, setNoticeMsg] = useState<string | null>(() =>
    connectNoticeMessage(initialNotice),
  );
  const pendingRef = useRef(false);
  const pendingPlatformRef = useRef<WizardPlatform | null>(null);
  const pollingRef = useRef(false);
  // The single in-flight 90s connect-cap timer id (null when none armed). A
  // DEDICATED ref (not an accumulating array) so a NEW connect attempt can
  // cancel the PRIOR attempt's cap before arming its own — mirroring the
  // closeWatchRef dispose pattern in runConnect. Without per-attempt
  // invalidation the cap was cleared only at unmount, so attempt-1's stale cap
  // survived into a within-90s attempt 2 and could fire against the SHARED
  // popupRef/pendingRef, clearing attempt 2's live state (R6-NEW-1).
  const capTimerRef = useRef<number | null>(null);
  const closeWatchRef = useRef<(() => void) | null>(null);
  // The live OAuth popup handle for the in-flight desktop connect (null in
  // same-tab / no-popup mode). Read by the poll finally + 90s cap to decide
  // whether pendingRef still reflects a genuinely-awaited attempt (rules 1-3):
  // pendingRef must be true IFF the popup is still open, OR the poll is still
  // running, OR the spinner is shown — never a HIDDEN pending window.
  const popupRef = useRef<Window | null>(null);
  const isMountedRef = useRef(true);
  // Latest successful /api/accounts snapshot — read synchronously at connect
  // CLICK time so the poll baseline is captured BEFORE OAuth upserts the new
  // account (see runConnect + runPolling). A ref (not state) so runConnect's
  // closure never reads a stale list.
  const accountsRef = useRef<readonly AccountRow[]>([]);
  // The pre-launch account-id baseline for the in-flight connect. Captured at
  // click time; null when no connect is pending (poll falls back to a fresh
  // snapshot). The desktop popup's oauth_complete fires AFTER the callback
  // already created the account, so snapshotting at poll-start would miss it.
  const baselineIdsRef = useRef<Set<string> | null>(null);
  // Set true the instant a VERIFIED completion signal is received for the
  // in-flight attempt (onSignal only reaches here on a genuine success — a
  // failure routes through onFailureSignal instead). Lets runPolling's
  // id-diff `done` check resolve on a REUSED account id (re-authing an
  // already-linked account) once we have proof this attempt succeeded,
  // instead of grinding through the full poll budget while the card already
  // reads "Connected". Reset per attempt in runConnect.
  const signalConfirmedRef = useRef(false);
  // Latest callback refs so the OAuth-signal effect (registered once) always
  // calls the current parent handler without re-subscribing on every render.
  const onPlatformConnectedRef = useRef(onPlatformConnected);
  onPlatformConnectedRef.current = onPlatformConnected;
  const onSelectedAccountIdsChangeRef = useRef(onSelectedAccountIdsChange);
  onSelectedAccountIdsChangeRef.current = onSelectedAccountIdsChange;
  // Mirror of `selectedIds` read synchronously by the poll + toggle handler,
  // which must never see a stale render's set.
  const selectedIdsRef = useRef<ReadonlySet<string>>(selectedIds);

  /** Set the ticked accounts, mirror them into the ref, and report upward. */
  const commitSelection = useCallback((next: ReadonlySet<string>) => {
    selectedIdsRef.current = next;
    if (isMountedRef.current) setSelectedIds(next);
    onSelectedAccountIdsChangeRef.current(Array.from(next));
  }, []);

  const refreshAccounts = useCallback(async (): Promise<
    readonly AccountRow[]
  > => {
    try {
      const res = await fetch("/api/accounts");
      if (!res.ok) return [];
      const next = parseAccounts(await res.json());
      accountsRef.current = next;
      if (isMountedRef.current) setAccounts(next);
      // PRUNE: a ticked account that has since been disconnected, or picked up
      // by another campaign, can no longer attach here — the server would
      // refuse it and report bound_elsewhere. Drop it rather than keep showing
      // a promise the commit will not honour. Only ever removes ids (every id
      // in the set originally came from this list), so a restored selection
      // survives as long as its accounts are still free.
      const claimable = new Set(
        next.filter((a) => a.campaignId === null).map((a) => a.id),
      );
      const pruned = new Set(
        Array.from(selectedIdsRef.current).filter((id) => claimable.has(id)),
      );
      if (pruned.size !== selectedIdsRef.current.size) commitSelection(pruned);
      return next;
    } catch {
      return [];
    }
  }, [commitSelection]);

  /**
   * Tick the account this platform just gained. `snapshotIds` is the
   * pre-connect id baseline: an id that is NOT in it is the account the creator
   * just linked, so it is ticked outright. When there is no baseline (a
   * same-tab redirect unloaded the page, so nothing survived to diff against —
   * pass null) or the diff finds nothing new (a re-auth reused an existing
   * row), fall back to the newest FREE account on that platform, but ONLY when
   * the creator has not already chosen one there — never silently override an
   * explicit tick.
   */
  const autoSelectForPlatform = useCallback(
    (
      list: readonly AccountRow[],
      platform: WizardPlatform,
      /** null = no baseline survived (same-tab redirect) — fill an EMPTY slot only. */
      snapshotIds: ReadonlySet<string> | null,
    ) => {
      const free = list.filter(
        (a) =>
          a.platform.toUpperCase() === platform.toUpperCase() &&
          a.campaignId === null,
      );
      if (free.length === 0) return;
      // /api/accounts is ordered createdAt desc, so index 0 is the newest.
      const fresh = snapshotIds
        ? free.find((a) => !snapshotIds.has(a.id))
        : undefined;
      const alreadyChosen = free.some((a) => selectedIdsRef.current.has(a.id));
      const pick = fresh ?? (alreadyChosen ? null : free[0]);
      if (!pick || selectedIdsRef.current.has(pick.id)) return;
      // ONE ACCOUNT PER PLATFORM PER CAMPAIGN — mirror the server's occupied
      // slot rule by replacing any prior pick on this platform.
      const next = new Set(selectedIdsRef.current);
      for (const other of free) next.delete(other.id);
      next.add(pick.id);
      commitSelection(next);
    },
    [commitSelection],
  );

  /**
   * Toggle one account. A bound-elsewhere account is NOT selectable — the
   * commit would refuse to move it — and picking a second account on a platform
   * replaces the first, because a campaign posts from one account per platform.
   */
  const toggleAccount = useCallback(
    (account: AccountRow) => {
      if (account.campaignId !== null) return;
      const next = new Set(selectedIdsRef.current);
      if (next.has(account.id)) {
        next.delete(account.id);
      } else {
        for (const other of accountsRef.current) {
          if (other.platform.toUpperCase() === account.platform.toUpperCase()) {
            next.delete(other.id);
          }
        }
        next.add(account.id);
      }
      commitSelection(next);
    },
    [commitSelection],
  );

  // True IFF the in-flight attempt's OAuth popup is still open. A null handle
  // means same-tab / no-popup mode (treated as "not open"); an unreadable handle
  // (cross-origin / COOP severed) is treated as STILL OPEN — matching
  // watchPopupClosed — so a transient access error never collapses a genuinely
  // live attempt into a hidden-pending window.
  const isPopupOpen = useCallback((): boolean => {
    const popup = popupRef.current;
    if (!popup) return false;
    try {
      return !popup.closed;
    } catch {
      return true;
    }
  }, []);

  // STRICT variant used ONLY by the 90s cap (R5-NEW-1): the cap is the ultimate
  // backstop against an indefinitely-stuck spinner, so it must fire whenever the
  // popup is NOT provably still open. Unlike isPopupOpen (which is deliberately
  // conservative — a THROWING/unreadable .closed, the COOP-severed cross-origin
  // handle watchPopupClosed explicitly supports, reads as "open"), this returns
  // true ONLY when the handle is readable AND .closed === false. A null,
  // unreadable, or throwing handle → false, so the cap proceeds to clear the
  // hidden-pending window instead of early-returning forever.
  const isPopupDefinitelyOpen = useCallback((): boolean => {
    try {
      return popupRef.current !== null && popupRef.current.closed === false;
    } catch {
      return false;
    }
  }, []);

  // Poll after a connect completes (desktop popup path): reconcile PFM (covers
  // the hosted-success page + any orphaned rows), then refresh until this
  // platform gains an account this poll didn't already see.
  const runPolling = useCallback(async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    const platform = pendingPlatformRef.current;
    try {
      // Prefer the PRE-LAUNCH baseline captured at click time. A desktop
      // popup's oauth_complete fires AFTER the callback already upserted the
      // new account, so a snapshot taken here would already contain it and the
      // id-diff below would never fire. Fall back to a fresh snapshot for paths
      // with no pre-launch capture (same-tab restore).
      const preBaseline = baselineIdsRef.current;
      const refreshed = await refreshAccounts();
      const snapshotIds = preBaseline ?? new Set(refreshed.map((a) => a.id));
      // SAME-TAB RESTORE: the OAuth redirect unloaded the page, so there is no
      // pre-connect baseline and the account was already upserted before we got
      // back — the id-diff below can never name it, and this poll will grind
      // its full budget without ever firing `done`. Fill the slot NOW from the
      // newest FREE account on the platform the creator just connected (and
      // only when they have not already picked one there), so the account they
      // just linked is the one the finish attaches.
      if (platform && preBaseline === null) {
        autoSelectForPlatform(refreshed, platform, null);
      }
      for (let i = 0; i < POLL_MAX_ATTEMPTS; i++) {
        await fetch("/api/accounts/sync-from-pfm", { method: "POST" }).catch(
          () => {},
        );
        const next = await refreshAccounts();
        const done = platform
          ? next.some(
              (a) =>
                a.platform.toUpperCase() === platform.toUpperCase() &&
                (!snapshotIds.has(a.id) || signalConfirmedRef.current),
            )
          : next.length > snapshotIds.size;
        if (done) {
          if (platform) {
            onPlatformConnectedRef.current(platform);
            // Tick the account this connect produced. Connecting an account
            // right here IS the creator saying "use this one", so it should not
            // also need a click — but everything ELSE in the list stays
            // untouched, which is the whole distinction the old card blurred.
            autoSelectForPlatform(next, platform, snapshotIds);
          }
          break;
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        if (!isMountedRef.current) return;
      }
    } finally {
      pollingRef.current = false;
      if (isMountedRef.current) setConnecting(null);
      // Pending-lifecycle rule 1 (R4-NEW-1): the poll no longer holds the
      // attempt. If the popup is CLOSED, or there was never a popup (same-tab /
      // no-popup restore), clear pendingRef too — otherwise a 30-90s HIDDEN
      // pending window remains (no spinner, no popup) in which a stray
      // same-origin oauth_complete or cross-tab oauth_signal would pass the
      // pendingRef guards and record the WRONG platform / paint an unrelated
      // banner. If the popup is STILL OPEN the user may legitimately be
      // mid-consent, so keep pendingRef and let the close-watcher (rule 2) own
      // the lifecycle from here.
      if (!isPopupOpen()) {
        pendingRef.current = false;
        closeWatchRef.current?.();
        closeWatchRef.current = null;
      }
    }
  }, [refreshAccounts, isPopupOpen, autoSelectForPlatform]);

  // Mount: reconcile PFM (covers hosted-success connects + a same-tab redirect
  // that resumed back into the wizard), then show what's connected.
  useEffect(() => {
    isMountedRef.current = true;
    let cancelled = false;
    void (async () => {
      await fetch("/api/accounts/sync-from-pfm", { method: "POST" }).catch(
        () => {},
      );
      if (!cancelled) await refreshAccounts();
    })();
    return () => {
      cancelled = true;
      isMountedRef.current = false;
      if (capTimerRef.current !== null) {
        window.clearTimeout(capTimerRef.current);
        capTimerRef.current = null;
      }
      closeWatchRef.current?.();
      closeWatchRef.current = null;
    };
  }, [refreshAccounts]);

  // Same-tab return: the creator connected via a full-page redirect, so no
  // popup signal ever fired. Reconcile + refresh, and record the platform so
  // the finish-time attach picks it up.
  useEffect(() => {
    if (!justConnectedPlatform) return;
    onPlatformConnectedRef.current(justConnectedPlatform);
    pendingPlatformRef.current = justConnectedPlatform;
    void runPolling();
  }, [justConnectedPlatform, runPolling]);

  // OAuth completion signals (desktop popup path) — postMessage + storage +
  // focus, exactly the trio /accounts + the create wizard listen for.
  useEffect(() => {
    const onSignal = (
      platformFromSignal?: string | null,
      verified = false,
      noticeCode?: string | null,
    ) => {
      if (!pendingRef.current) return;
      // NUDGE vs TERMINAL (P2 fix-round-4): a payload-less NUDGE — a bare window
      // refocus or an unparseable storage event (verified === false) — must NOT
      // consume the pending connect. It only kicks the completion-check poll,
      // leaving pendingRef AND the popup-close watch intact so a subsequent
      // TERMINAL outcome is still processed. Consuming on a nudge (the round-3
      // regression) let a later popup DENY hit onFailureSignal's !pending guard
      // and get swallowed — no error banner, spinner stuck until the ~30s poll
      // cap; a focus-then-success likewise dropped the trial_recycled notice.
      // Only a TERMINAL signal (a verified success here, or onFailureSignal for a
      // failure) consumes pendingRef.
      if (!verified) {
        void runPolling();
        return;
      }
      pendingRef.current = false;
      closeWatchRef.current?.();
      closeWatchRef.current = null;
      // A verified success reaching this point is itself proof THIS attempt
      // succeeded, even when the resulting account row reuses an ALREADY-
      // linked id (a re-auth) — let runPolling's id-diff `done` check accept
      // that case too. See signalConfirmedRef's declaration.
      signalConfirmedRef.current = true;
      // Popup-path plan-downgrade notice (D2): a recycled connect SUCCEEDS but
      // the completion payload carries notice=<code>; surface it as the
      // non-blocking warning banner so the popup creator sees the downgrade too,
      // exactly as the same-tab path does via initialNotice.
      const noticeText = connectNoticeMessage(noticeCode);
      if (noticeText && isMountedRef.current) setNoticeMsg(noticeText);
      const platform =
        (platformFromSignal?.toLowerCase() as WizardPlatform | undefined) ??
        pendingPlatformRef.current ??
        undefined;
      if (platform) {
        pendingPlatformRef.current = platform;
        // This is a VERIFIED success payload (oauth_complete with success !==
        // false and an explicit platform): itself proof the platform connected.
        // The account was upserted server-side BEFORE this signal fired, so the
        // id-diff poll can't re-detect it. Record it NOW so finish attaches it,
        // independent of the poll.
        onPlatformConnectedRef.current(platform);
      }
      void runPolling();
    };
    // A failed/cancelled desktop-popup connect posts {success:false, errorReason}.
    // Clear the spinner AND carry errorReason into the SAME inline banner the
    // same-tab path uses (initialError → errorMsg), so the creator sees WHY the
    // connect failed instead of the spinner silently vanishing (P2-2 desktop).
    // A payload with no errorReason (older popup / bare cancel) just clears the
    // spinner, exactly as before.
    const onFailureSignal = (
      errorReason?: string | null,
      platform?: string | null,
      detail?: string | null,
    ) => {
      // Mirror onSignal's guard EXACTLY (D3): an unrelated same-origin OAuth
      // failure firing while step 5 is mounted but no connect is pending here
      // must be ignored — otherwise it clears an in-flight spinner or paints a
      // misleading banner for a connect this step never launched.
      if (!pendingRef.current) return;
      pendingRef.current = false;
      closeWatchRef.current?.();
      closeWatchRef.current = null;
      if (isMountedRef.current) {
        setConnecting(null);
        const msg = connectErrorMessage(errorReason, platform, detail);
        if (msg) setErrorMsg(msg);
      }
    };
    const messageHandler = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const data = e.data as {
        type?: string;
        platform?: string;
        success?: boolean;
        errorReason?: string | null;
        detail?: string | null;
        notice?: string | null;
      };
      if (data?.type !== "oauth_complete") return;
      if (data.success === false) {
        onFailureSignal(data.errorReason, data.platform, data.detail);
        return;
      }
      onSignal(data.platform, true, data.notice);
    };
    const storageHandler = (e: StorageEvent) => {
      if (e.key !== "oauth_signal" || !e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue) as {
          platform?: string;
          success?: boolean;
          errorReason?: string | null;
          detail?: string | null;
          notice?: string | null;
        };
        if (parsed?.success === false) {
          onFailureSignal(parsed.errorReason, parsed.platform, parsed.detail);
          return;
        }
        onSignal(parsed?.platform, true, parsed?.notice);
      } catch {
        onSignal();
      }
    };
    const focusHandler = () => onSignal();
    window.addEventListener("message", messageHandler);
    window.addEventListener("storage", storageHandler);
    window.addEventListener("focus", focusHandler);
    return () => {
      window.removeEventListener("message", messageHandler);
      window.removeEventListener("storage", storageHandler);
      window.removeEventListener("focus", focusHandler);
    };
  }, [runPolling]);

  const runConnect = useCallback(
    (platform: GatedConnectPlatform) => {
      closeWatchRef.current?.();
      closeWatchRef.current = null;
      // Cancel the PRIOR attempt's 90s cap before arming a new one (R6-NEW-1):
      // an uncancelled stale cap fires against the SHARED popupRef/pendingRef of
      // THIS new attempt and can clear its live state. Mirrors the closeWatchRef
      // dispose directly above; the cap timer was previously cleared only at
      // unmount, so a within-90s retry inherited attempt-1's live cap.
      if (capTimerRef.current !== null) {
        window.clearTimeout(capTimerRef.current);
        capTimerRef.current = null;
      }
      // Reset the popup handle up front: a same-tab / popup-blocked launch
      // (redirect path below) leaves it null so the poll finally / cap treat the
      // attempt as no-popup mode (rules 1 & 3).
      popupRef.current = null;
      pendingRef.current = true;
      signalConfirmedRef.current = false;
      pendingPlatformRef.current = platform;
      setConnecting(platform);
      // A fresh attempt clears any prior same-tab failure banner.
      setErrorMsg(null);

      // Capture the account-id baseline BEFORE launching OAuth. The callback
      // upserts the new account before the desktop popup's oauth_complete
      // fires, so a baseline taken at poll-start would already include it and
      // the id-diff would never detect the connect (P1-1). accountsRef holds
      // the latest successful /api/accounts snapshot.
      baselineIdsRef.current = new Set(accountsRef.current.map((a) => a.id));

      // Persist wizard state BEFORE launching — a mobile / popup-blocked
      // connect is a same-tab redirect that unloads this page.
      onPersistBeforeRedirect();

      const returnTo = `/campaigns/join?master=${encodeURIComponent(masterId)}`;
      const launch = launchOAuthWithPopupFallback(
        `/api/oauth/${platform}?returnUrl=${encodeURIComponent(returnTo)}`,
      );
      // Mobile redirect, OR a desktop popup the browser blocked (converted to
      // the same same-tab redirect) — the page is unloading; no watchdogs.
      if (launch.mode === "redirect") return;

      // Track the live popup handle so the poll finally + 90s cap can tell
      // whether the attempt is still genuinely in progress (popup open) or has
      // become a hidden-pending window (popup closed).
      // launchOAuthWithPopupFallback converts a blocked (null) popup into the
      // redirect path above, so this handle is non-null on the popup path.
      popupRef.current = launch.window;

      // Desktop popup: clear the spinner the instant the user closes/cancels
      // the popup (a cancel emits no OAuth signal).
      closeWatchRef.current = watchPopupClosed(launch.window, () => {
        closeWatchRef.current = null;
        if (pollingRef.current || !pendingRef.current) return;
        pendingRef.current = false;
        if (isMountedRef.current) setConnecting(null);
        // Final catch-up refresh: covers the rare race where the signal was
        // missed (e.g. a postMessage that never arrived) and the account
        // actually did land — the list should reflect the true state either
        // way, matching StepAccounts' equivalent fallback.
        void refreshAccounts();
      });

      // Backstop (pending-lifecycle rule 3): never trap the step in a spinner if
      // neither a signal nor a popup-close ever arrives. When the popup is
      // CLOSED or absent, clear the pending attempt UNCONDITIONALLY — there is
      // no visible attempt, so a lingering pendingRef would be a hidden-pending
      // window a stray signal could hijack. When the popup is STILL OPEN the
      // attempt is genuinely in progress (visible to the user), so keep
      // pendingRef and let the close-watcher / a terminal signal finish it
      // rather than force-clearing a live consent.
      const cap = window.setTimeout(() => {
        // STRICT check (R5-NEW-1): early-return ONLY when the popup is provably
        // still open (readable handle, .closed === false). A THROWING/severed or
        // null handle falls through to clear — otherwise a COOP-severed handle
        // with no OAuth signal would leave pendingRef + spinner + disabled
        // Continue stuck INDEFINITELY, defeating the backstop.
        if (isPopupDefinitelyOpen()) return;
        pendingRef.current = false;
        closeWatchRef.current?.();
        closeWatchRef.current = null;
        if (!pollingRef.current) {
          if (isMountedRef.current) setConnecting(null);
          void refreshAccounts();
        }
      }, SPINNER_CAP_MS);
      // Track the single active cap so the NEXT attempt (or unmount) can cancel
      // it; a new attempt's dispose above clears whatever this holds (R6-NEW-1).
      capTimerRef.current = cap;
    },
    [masterId, onPersistBeforeRedirect, refreshAccounts, isPopupDefinitelyOpen],
  );

  const { requestConnect, modalProps } = useConnectWithWarning(runConnect);

  const byPlatform = (p: WizardPlatform) =>
    accounts.filter((a) => a.platform.toUpperCase() === p.toUpperCase());

  const CARD_META: Record<
    WizardPlatform,
    { title: string; icon: React.ReactNode; buttonClass: string }
  > = {
    // ── Instagram CTA: flat brand fill, matching its TikTok sibling ────────
    // This was `bg-gradient-to-tr from-purple-600 via-pink-500 to-orange-400`
    // with a coloured drop shadow. Two problems. V2.1 uses no gradients and no
    // shadows (depth is structural), and the TikTok entry directly below
    // already expressed its brand as a FLAT token fill — Instagram was the
    // only platform painting a 3-stop ramp. Worse, the label is white, and
    // white on the `to-orange-400` end measured ~2.1:1.
    //
    // Now `bg-instagram` (--color-instagram #E1306C, same in both themes, the
    // token that already backed the `text-instagram` icon beside it).
    //
    // ⚠️ KNOWN GAP, deliberately not papered over: white on #E1306C is
    // 4.34:1. That clears AA for large text but NOT the 4.5:1 required at this
    // 14px label — it is a big improvement on the ~2.1:1 it replaced, not a
    // pass. Platform brand colours are frozen here by the same rule that keeps
    // Discord's #5865F2 and YouTube red intact, so closing the last 0.16
    // means either darkening the brand token app-wide or dropping the brand
    // read on this CTA. That is an owner call, tracked with the Toggle
    // knob-colour deferral — do not "fix" it by silently re-tinting the token.
    instagram: {
      title: "Instagram",
      icon: <Instagram className="h-4 w-4 text-instagram" />,
      buttonClass:
        "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-semibold bg-instagram text-white opacity-95 hover:opacity-100 transition-opacity duration-200 disabled:opacity-60",
    },
    tiktok: {
      title: "TikTok",
      icon: <TikTokIcon className="h-4 w-4" />,
      buttonClass:
        "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-medium bg-tiktok text-white dark:text-black opacity-95 hover:opacity-100 shadow-md shadow-black/25 transition-all duration-200 disabled:opacity-60",
    },
    youtube: {
      title: "YouTube",
      icon: <YouTubeIcon className="h-4 w-4" />,
      buttonClass:
        "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-medium bg-[var(--chart-youtube)] text-white opacity-95 hover:opacity-100 shadow-md shadow-black/15 transition-all duration-200 disabled:opacity-60",
    },
    facebook: {
      title: "Facebook",
      icon: <FacebookIcon className="h-4 w-4" />,
      buttonClass:
        "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-medium bg-[var(--chart-facebook)] text-white opacity-95 hover:opacity-100 shadow-md shadow-black/15 transition-all duration-200 disabled:opacity-60",
    },
  };

  const renderCard = (platform: WizardPlatform) => {
    const { title, icon, buttonClass } = CARD_META[platform];
    const linked = byPlatform(platform);
    const busy = connecting === platform;
    // THE DISTINCTION THIS CARD EXISTS TO MAKE (owner report 2026-08). Three
    // states, never conflated again:
    //   picked   — ticked here → the finish-commit attaches it to THIS campaign
    //   free     — the creator owns it, nothing is posting from it, one click
    //              away from being picked
    //   inUse    — already posting for ANOTHER campaign; the commit refuses to
    //              move it (never-steal), so it is shown and NOT selectable
    const picked = linked.filter((a) => selectedIds.has(a.id));
    const inUse = linked.filter((a) => a.campaignId !== null);
    return (
      <motion.div key={platform} variants={stepItemVariants}>
        <Card className="p-5 h-full flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl surface-secondary border border-themed">
                {icon}
              </div>
              <h3 className="font-semibold text-themed">{title}</h3>
            </div>
            {/* Only ever claims what the commit will actually do. The old chip
                said "Connected" whenever the creator owned ANY account on this
                platform — including ones posting for other campaigns — which
                read as "attached to this campaign" and was never true. */}
            {picked.length > 0 && (
              <span className="flex items-center gap-1 text-xs text-[var(--color-success)] font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" /> Attaches on finish
              </span>
            )}
          </div>
          <div className="flex-1 space-y-2">
            {linked.map((a) => {
              const boundElsewhere = a.campaignId !== null;
              const isPicked = selectedIds.has(a.id);
              if (boundElsewhere) {
                return (
                  <div
                    key={a.id}
                    data-testid={`account-in-use-${a.id}`}
                    className="p-3 rounded-xl surface-secondary border border-themed flex flex-wrap items-center gap-x-2 gap-y-1 opacity-70"
                  >
                    <div className="w-1.5 h-1.5 rounded-full bg-[var(--glass-text-dim)]" />
                    <span className="text-sm text-themed-muted">
                      @{a.username}
                    </span>
                    <span className="ml-auto text-xs text-themed-dim">
                      On {a.campaignName ?? "another campaign"}
                    </span>
                  </div>
                );
              }
              return (
                <button
                  key={a.id}
                  type="button"
                  role="checkbox"
                  aria-checked={isPicked}
                  onClick={() => toggleAccount(a)}
                  className={`w-full p-3 rounded-xl surface-secondary border text-left flex flex-wrap items-center gap-x-2 gap-y-1 transition-colors ${
                    isPicked
                      ? "border-[var(--color-success)]"
                      : "border-themed hover:border-[var(--border-strong)]"
                  }`}
                >
                  <div
                    className={`w-1.5 h-1.5 rounded-full ${
                      isPicked
                        ? "bg-[var(--color-success)]"
                        : "bg-[var(--glass-text-dim)]"
                    }`}
                  />
                  <span className="text-sm text-themed-muted">@{a.username}</span>
                  {/* Deliberately NOT the same string as the card chip above:
                      the chip is the platform's verdict, this is one row's
                      state, and two identical labels made "which of these four
                      is actually going to attach?" unanswerable at a glance —
                      the original complaint. */}
                  <span className="ml-auto text-xs text-themed-dim">
                    {isPicked ? "Will attach" : "Use here"}
                  </span>
                </button>
              );
            })}
            {linked.length === 0 && !busy && (
              <p className="text-sm text-themed-dim">
                Connect the {title} account this campaign posts from.
              </p>
            )}
            {linked.length > 0 && inUse.length === linked.length && !busy && (
              <p className="text-sm text-themed-dim">
                Every {title} account you have is already posting for another
                campaign. Connect another one to use it here.
              </p>
            )}
            {busy && (
              <div className="flex items-center gap-2 text-sm text-themed-muted">
                <Spinner size="sm" /> Connecting… finish in the popup window.
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => requestConnect(platform)}
            disabled={busy}
            className={buttonClass}
          >
            {icon}
            <span className="ml-2">
              {linked.length > 0
                ? `Connect another ${title}`
                : `Connect ${title}`}
            </span>
          </button>
        </Card>
      </motion.div>
    );
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Share2}
        kicker="Step 5"
        title="Connect accounts"
        sub="Pick which of your accounts this campaign posts from, or connect a new one. Only the accounts you pick here attach when you finish — anything already posting for another campaign stays where it is."
      />

      {errorMsg && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-3 rounded-xl border border-[var(--color-danger)] bg-red-50 px-4 py-3 text-sm text-[var(--color-danger)] dark:border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] dark:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)]"
        >
          <span className="flex-1">{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="shrink-0 font-medium text-[var(--color-danger)] hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* NON-BLOCKING notice (D2): the connect SUCCEEDED but a plan downgrade
          (trial_recycled) applied — amber warning styling, deliberately DISTINCT
          from the red error banner above so the creator reads "connected, but…"
          not "failed". Never suppressed. */}
      {noticeMsg && (
        <div
          role="status"
          className="mt-4 flex items-start gap-3 rounded-xl border border-[var(--color-warning)] bg-amber-50 px-4 py-3 text-sm text-[var(--color-warning)] dark:border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] dark:bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)]"
          data-testid="connect-notice"
        >
          <span className="flex-1">{noticeMsg}</span>
          <button
            type="button"
            onClick={() => setNoticeMsg(null)}
            className="shrink-0 font-medium text-[var(--color-warning)] hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
        {PLATFORMS.map(renderCard)}
      </div>

      <p className="mt-4 text-xs text-themed-dim">
        Picking is optional — you can add or remove accounts anytime later from
        the campaign page. Nothing here is attached until you finish, and an
        account posting for another campaign is never moved.
      </p>

      {/* While a desktop-popup connect is in flight the opener stays
          interactive — advancing/finishing here would build a finish payload
          WITHOUT the platform hint, permanently orphaning the account. Hold
          "Continue" until the connect resolves (success/failure/popup-close or
          the 90s watchdog all clear `connecting`). */}
      {connecting && (
        <p className="mt-4 flex items-center gap-2 text-xs text-themed-muted">
          <Spinner size="sm" /> Waiting for {CARD_META[connecting].title}… finish
          the connect (or close its window) to continue.
        </p>
      )}

      {/* Connecting stays OPTIONAL — with no connect in flight, "Continue"
          advances with or without any account, exactly as before. */}
      <StepActions
        primaryLabel="Continue"
        onPrimary={onNext}
        onBack={onBack}
        primaryDisabled={connecting !== null}
      />

      <ConnectWarmupWarningModal {...modalProps} />
    </motion.div>
  );
}
