/**
 * OAuth launch — popup on desktop, full-page redirect on mobile.
 *
 * Why a popup on desktop?
 * When a user connects multiple Instagram/TikTok accounts across campaigns,
 * the browser's existing cookies auto-select the logged-in account.
 * A popup gives the user a separate context to log out / switch accounts
 * before authorizing. Combined with force-auth params on the OAuth URL,
 * this ensures they can pick which account to connect.
 *
 * The popup navigates to /api/oauth/<platform>, which redirects to the
 * platform's authorize page. After the callback completes, the callback
 * route closes the popup and signals the opener via postMessage.
 *
 * Why NOT a popup on mobile?
 * Mobile browsers — iOS Safari in particular — routinely block or mishandle
 * `window.open`. Even when a popup opens, the cross-origin OAuth redirect
 * (instagram.com / tiktok.com / accounts.google.com) severs `window.opener`
 * via COOP, so the popup's `postMessage` never reaches the opener tab. The
 * `storage` event only fires in OTHER same-origin tabs (the OAuth tab is
 * cross-origin mid-flow), and the focus/visibility fallbacks are unreliable
 * on mobile tab switching. The net result on mobile is a connect that the
 * opener never learns completed: an infinite "Connecting…" spinner (cleared
 * only by the 90s hard cap) with no account added, or an account that's added
 * but never reflected without a manual refresh.
 *
 * On mobile we therefore do a FULL-PAGE redirect to the OAuth start route.
 * The callback's `popupCloseOrRedirect` helper already falls back to a
 * full-page redirect (to `/accounts?success=…` or
 * `/campaigns/[id]?success=…`) when `window.opener` is unusable, so the user
 * lands back on the originating page, which detects the just-connected
 * account from the `?success`/`?error` query param plus an on-mount re-fetch.
 */

import {
  OAUTH_TRANSPORT_PARAM,
  type OAuthTransport,
} from "@/lib/oauth-transport";
import { sendOAuthBeacon } from "@/lib/oauth-telemetry";

const POPUP_WIDTH = 500;
const POPUP_HEIGHT = 700;

/**
 * Stamp the chosen transport onto the OAuth-start URL. The launcher is the
 * ONLY place that knows whether this connect is a popup or a full-page redirect,
 * so it records that fact here; the start route persists it to the
 * `oauth_transport` cookie and the callback reads it to pick a real 302 vs the
 * HTML+postMessage bridge. Correct `?`/`&` separator so an existing
 * `?campaignId=`/`?returnUrl=` is preserved.
 */
function withTransport(url: string, transport: OAuthTransport): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}${OAUTH_TRANSPORT_PARAM}=${transport}`;
}

/**
 * Poll cadence (ms) for `watchPopupClosed`. 500ms is responsive enough that a
 * cancelled connect clears its spinner near-instantly, without busy-waiting.
 */
const POPUP_CLOSED_POLL_MS = 500;

/**
 * Recover the platform slug from an OAuth-start URL (`/api/oauth/<slug>[…]`).
 *
 * Pure + bounded on purpose: the telemetry sink allow-lists the BRANCH but
 * only length-caps the platform, so this is the choke point that guarantees no
 * free text ever reaches a log line. Anything that isn't a plain slug — and any
 * URL that isn't an OAuth-start URL at all — yields `null` rather than a guess.
 */
export function oauthPlatformFromStartUrl(url: string): string | null {
  const m = /\/api\/oauth\/([a-z0-9-]{1,32})(?![a-z0-9-])/i.exec(url);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * Outcome of launching the OAuth flow. Callers branch on `mode` so the
 * desktop popup path can wire up its popup-closed + spinner-cap watchdogs,
 * while the mobile redirect path skips them entirely (the page is about to
 * unload — there is no opener to watch).
 *
 *   - `popup`    → a popup window was opened; `window` is the handle (or
 *                  `null` if the browser blocked it even on desktop, in
 *                  which case the caller should fall back to its watchdogs).
 *   - `redirect` → the current page is navigating to the OAuth route; the
 *                  component is about to unmount.
 */
export type OAuthLaunchResult =
  | { readonly mode: "popup"; readonly window: Window | null }
  | { readonly mode: "redirect" };

/**
 * Decide whether the OAuth flow should use a full-page redirect instead of
 * a popup. Pure + injectable so it's unit-testable without a real browser.
 *
 * Redirect (mobile path) when ANY of:
 *   - the user-agent looks like a phone/tablet, OR
 *   - the device reports touch points and a coarse pointer (touch-primary),
 *
 * Desktop (popup path) otherwise. Defaults to the popup path when the
 * environment can't be inspected (SSR / missing globals) — desktop is the
 * safe default since the popup flow has a redirect fallback of its own.
 */
export function shouldUseRedirectFlow(
  env: {
    readonly userAgent?: string | null;
    readonly maxTouchPoints?: number | null;
    readonly coarsePointer?: boolean | null;
  } = readBrowserEnv(),
): boolean {
  const ua = (env.userAgent ?? "").toLowerCase();
  // Covers iPhone, iPad (modern iPadOS reports "Macintosh", caught below by
  // touch), Android phones/tablets, and the common mobile UA tokens.
  const mobileUaRe =
    /android|iphone|ipad|ipod|iemobile|blackberry|opera mini|opera mobi|mobile|silk|kindle|windows phone/;
  if (mobileUaRe.test(ua)) return true;

  // iPadOS 13+ masquerades as desktop Safari ("Macintosh") but reports
  // touch points. A touch-primary device with a coarse pointer is a phone
  // or tablet regardless of UA.
  const touchPoints = env.maxTouchPoints ?? 0;
  if (touchPoints > 1 && env.coarsePointer === true) return true;

  return false;
}

/** Snapshot the browser globals `shouldUseRedirectFlow` inspects. */
function readBrowserEnv(): {
  userAgent: string | null;
  maxTouchPoints: number | null;
  coarsePointer: boolean | null;
} {
  if (typeof navigator === "undefined") {
    return { userAgent: null, maxTouchPoints: null, coarsePointer: null };
  }
  let coarsePointer: boolean | null = null;
  try {
    coarsePointer =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(pointer: coarse)").matches
        : null;
  } catch {
    coarsePointer = null;
  }
  return {
    userAgent: navigator.userAgent ?? null,
    maxTouchPoints:
      typeof navigator.maxTouchPoints === "number"
        ? navigator.maxTouchPoints
        : null,
    coarsePointer,
  };
}

/**
 * Opens the OAuth flow in a centered popup window (desktop path).
 *
 * Still used directly by flows that genuinely need a popup regardless of
 * device (e.g. the Google Drive file picker on /posts/create). The
 * account-connect flow should call `startOAuthFlow` instead so it picks the
 * mobile-friendly redirect path automatically.
 */
export function openOAuthPopup(url: string): Window | null {
  const left = Math.round(window.screenX + (window.innerWidth - POPUP_WIDTH) / 2);
  const top = Math.round(window.screenY + (window.innerHeight - POPUP_HEIGHT) / 2);

  return window.open(
    url,
    "oauth_popup",
    `width=${POPUP_WIDTH},height=${POPUP_HEIGHT},left=${left},top=${top},toolbar=no,menubar=no,location=yes,status=no`,
  );
}

/**
 * Launch the account-connect OAuth flow, picking the right transport for the
 * device: a popup on desktop, a full-page redirect on mobile.
 *
 * Returns an `OAuthLaunchResult` so the caller can decide whether to arm its
 * popup watchdogs (desktop) or simply let the page navigate away (mobile).
 *
 * `forceRedirect` lets tests / callers force the redirect path. The redirect
 * navigation goes through the injectable `navigate` callback (defaults to
 * `window.location.assign`) so it can be asserted in unit tests without a
 * real navigation.
 */
export function startOAuthFlow(
  url: string,
  opts: {
    readonly forceRedirect?: boolean;
    readonly navigate?: (url: string) => void;
  } = {},
): OAuthLaunchResult {
  const useRedirect = opts.forceRedirect ?? shouldUseRedirectFlow();
  if (useRedirect) {
    const navigate =
      opts.navigate ??
      ((to: string) => {
        // `assign` keeps the originating page in history so the browser Back
        // button returns the user to /accounts or /campaigns/[id].
        window.location.assign(to);
      });
    // Stamp transport=redirect so the callback emits a real 302 to the surface
    // instead of relying on an inline-script `window.location.href` (which a
    // webview can defer and a CSP-miss can block → a blank "nothing happens").
    navigate(withTransport(url, "redirect"));
    return { mode: "redirect" };
  }
  return { mode: "popup", window: openOAuthPopup(withTransport(url, "popup")) };
}

/**
 * Launch the account-connect OAuth flow with a popup-BLOCKED fallback.
 *
 * On strict desktop browsers (Windows Chrome/Edge with popups disabled)
 * `window.open` returns `null`. The old callers guarded every popup watchdog
 * behind `if (popup)`, so a null popup armed NOTHING — the user was left with
 * only the 90s spinner cap and no way to complete the connect. Here we detect
 * that null handle and fall back to the SAME same-tab redirect flow mobile
 * already uses: re-launch with `forceRedirect`, navigating to the identical
 * `url` (campaignId is embedded in the query string, so campaign context is
 * preserved), and the callback's `be_*` query-param return path (PR #844)
 * completes it same-tab.
 *
 * Returns:
 *   - `{mode:"popup", window}`  → a LIVE popup (window is guaranteed non-null);
 *     the caller wires up its popup-closed + spinner-cap watchdogs.
 *   - `{mode:"redirect"}`       → the mobile redirect path; the page is
 *     unloading, no watchdogs needed.
 *   - `{mode:"redirect", blockedFallback:true}` → desktop popup was blocked and
 *     we navigated same-tab as the fallback; the page is unloading. Callers
 *     branch on `mode === "redirect"` and return early either way.
 *
 * OBSERVABILITY: the blocked-popup branch fires a `popup_blocked_fallback`
 * beacon. That branch has existed in the telemetry allow-list since it was
 * introduced but NOTHING ever emitted it, so in production this population was
 * indistinguishable from an ordinary mobile redirect — two transports with
 * genuinely different failure modes collapsed into one unlabelled bucket. The
 * beacon goes out BEFORE the navigation because the page is about to unload
 * (hence `sendBeacon`, not `fetch`), and it can never block or throw.
 *
 * The MOBILE redirect path deliberately does NOT beacon: choosing a full-page
 * redirect on a phone is the intended design, not a degraded fallback, and
 * conflating them would re-create exactly the ambiguity this fixes.
 */
export function launchOAuthWithPopupFallback(
  url: string,
  opts: {
    readonly forceRedirect?: boolean;
    readonly navigate?: (url: string) => void;
    /** Injectable beacon transport — tests assert the payload without
     * stubbing `navigator.sendBeacon` (jsdom has no implementation). */
    readonly beacon?: (url: string, body: string) => void;
  } = {},
): OAuthLaunchResult & { readonly blockedFallback?: boolean } {
  const first = startOAuthFlow(url, opts);
  if (first.mode === "redirect") return first;
  if (first.window) return first;
  // Desktop popup blocked (window.open → null). Report it, then fall back to
  // the same-tab redirect flow, preserving the campaignId embedded in `url`.
  sendOAuthBeacon(
    {
      branch: "popup_blocked_fallback",
      platform: oauthPlatformFromStartUrl(url),
      transport: "redirect",
    },
    opts.beacon,
  );
  startOAuthFlow(url, { forceRedirect: true, navigate: opts.navigate });
  return { mode: "redirect", blockedFallback: true };
}

/**
 * Is this popup handle PROVABLY still open?
 *
 * Deliberately strict, and the asymmetry is the whole point. `true` is
 * returned only for a readable handle that reports `closed === false`;
 * a `null` handle, or one whose `.closed` access THROWS (COOP-severed),
 * returns `false`.
 *
 * WHY — the 90s spinner cap must not punish a slow user:
 * The connect surfaces arm a hard cap that clears the spinner (and now fires
 * a user-visible toast + a `connect_timeout` beacon) when no OAuth signal has
 * arrived. But "no signal yet" is NOT the same as "abandoned": the PFM
 * interstitial + Meta login + reCAPTCHA + 2FA routinely runs past 90s with the
 * popup sitting open and the user mid-consent. Firing the cap there shows a red
 * error for a connect that is about to succeed, and — worse — poisons the
 * `connect_timeout` metric with still-live popups, so it can no longer size the
 * abandonment population it exists to size. Consulting the popup handle the
 * caller already holds distinguishes the two.
 *
 * The strictness runs the other way for a good reason too: treating an
 * UNREADABLE handle as "open" would let a COOP-severed popup with no signal
 * pin the spinner open indefinitely, defeating the backstop the cap exists to
 * be. Unknown ⇒ fall through and clear. (`watchPopupClosed` makes the opposite
 * call for the opposite reason: it treats unreadable as "not closed" so a
 * transient access error can't spuriously *reset* a live flow, and the cap
 * remains the ultimate backstop behind it.)
 */
export function isPopupDefinitelyOpen(popup: Window | null): boolean {
  try {
    return popup !== null && popup.closed === false;
  } catch {
    return false;
  }
}

/**
 * Watch an OAuth popup for the user closing it, and fire `onClose` exactly
 * once when it does. Returns a disposer that stops watching (idempotent).
 *
 * WHY THIS EXISTS — the stuck-"Connecting…" bug:
 * Connect buttons set a loading spinner synchronously on click, then wait for
 * the OAuth callback to signal completion (postMessage / storage / focus). If
 * the user CLOSES the popup without finishing (or cancels the consent screen),
 * none of those signals ever fire, so nothing clears the spinner — it hangs
 * until a hard cap (or, on the surfaces that never had a cap, forever). The
 * opener cannot observe the popup's lifecycle through `window.opener`
 * (cross-origin COOP severs it mid-flow), but the `WindowProxy.closed` boolean
 * that `window.open` returns IS readable from the opener, so polling it on an
 * interval is the standard, robust way to learn the popup went away.
 *   → MDN: `Window.closed` is Baseline "widely available"; the common pattern
 *     is `setInterval(() => { if (popup.closed) { clearInterval(id); … } })`.
 *
 * Contract:
 *   - `onClose` fires AT MOST once; the interval is cleared the moment the
 *     popup is seen closed.
 *   - The caller MUST also invoke the returned disposer:
 *       • on a genuine success signal (so a subsequent close can't reset a
 *         flow that already completed), and
 *       • on unmount (so the interval never outlives the component).
 *
 * COOP caveat: if the OAuth start route were served with a
 * `Cross-Origin-Opener-Policy` that forces a NEW browsing-context group, the
 * returned handle is severed and `.closed` reads `true` immediately — `onClose`
 * would fire right away. Our popup opens a SAME-ORIGIN start route
 * (`/api/oauth/*`) first, so the handle stays live and `.closed` tracks the
 * real popup across the later cross-origin OAuth hops. Reads are wrapped in
 * try/catch and an unreadable handle is treated as "still open" so a transient
 * cross-origin access error can't spuriously reset the caller's spinner (the
 * caller's own cap is the ultimate backstop).
 *
 * A `null` popup (blocked by the browser — `window.open` returns `null`) is
 * NOT watched; there is nothing to poll and the caller's cap/fallback covers
 * it. The returned disposer is still safe to call.
 */
export function watchPopupClosed(
  popup: Window | null,
  onClose: () => void,
  opts: { readonly intervalMs?: number } = {},
): () => void {
  if (!popup) return () => {};

  const intervalMs = opts.intervalMs ?? POPUP_CLOSED_POLL_MS;
  let fired = false;
  let intervalId: ReturnType<typeof setInterval> | null = null;

  const stop = () => {
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  };

  intervalId = setInterval(() => {
    let closed = false;
    try {
      closed = popup.closed;
    } catch {
      // A cross-origin / COOP-severed handle can throw on access in some
      // engines — treat "unreadable" as "still open" and keep polling.
      closed = false;
    }
    if (!closed) return;
    stop();
    if (fired) return;
    fired = true;
    onClose();
  }, intervalMs);

  return stop;
}
