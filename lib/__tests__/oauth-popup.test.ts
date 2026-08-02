// @vitest-environment jsdom
/**
 * OAuth launch transport selection — mobile redirect vs desktop popup.
 *
 * Pins the mobile-connect fix: on mobile the account-connect flow must do a
 * FULL-PAGE redirect to the OAuth route instead of `window.open`, because
 * mobile browsers (esp. iOS Safari) block/mishandle popups and the
 * cross-origin OAuth redirect severs `window.opener` so the popup's
 * postMessage never reaches the opener — the connect silently never
 * completes. Desktop keeps the popup (lets the user switch accounts in a
 * separate context).
 *
 * `shouldUseRedirectFlow` is pure (env injected) so every device case is
 * exercised without a real browser. `startOAuthFlow` is tested through its
 * injectable `navigate` + `forceRedirect` seams so the redirect path can be
 * asserted without a real navigation, and the popup path without a real
 * `window.open`.
 *
 * `watchPopupClosed` pins the stuck-"Connecting…" fix: when the user closes
 * the OAuth popup WITHOUT completing the flow, no postMessage / storage /
 * focus signal ever fires, so the caller's spinner would hang forever. The
 * util polls `popup.closed` and invokes the caller's reset callback exactly
 * once on close, clearing the interval on close AND on the disposer (which
 * the caller runs on success + unmount). The tests below simulate a popup
 * that closes without success and assert the callback fires and the poll
 * interval is cleared — they FAIL against the pre-fix code (no such util).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  isPopupDefinitelyOpen,
  launchOAuthWithPopupFallback,
  oauthPlatformFromStartUrl,
  shouldUseRedirectFlow,
  startOAuthFlow,
  watchPopupClosed,
} from "@/lib/oauth-popup";

describe("shouldUseRedirectFlow", () => {
  const IPHONE_UA =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
  const ANDROID_UA =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
  const IPADOS_UA =
    // iPadOS 13+ masquerades as desktop Safari ("Macintosh") — UA alone misses it.
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
  const DESKTOP_CHROME_UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  const DESKTOP_WINDOWS_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

  it("redirects for an iPhone user-agent", () => {
    expect(
      shouldUseRedirectFlow({
        userAgent: IPHONE_UA,
        maxTouchPoints: 5,
        coarsePointer: true,
      }),
    ).toBe(true);
  });

  it("redirects for an Android phone user-agent", () => {
    expect(
      shouldUseRedirectFlow({
        userAgent: ANDROID_UA,
        maxTouchPoints: 5,
        coarsePointer: true,
      }),
    ).toBe(true);
  });

  it("redirects for iPadOS even though its UA says 'Macintosh' (touch + coarse pointer)", () => {
    expect(
      shouldUseRedirectFlow({
        userAgent: IPADOS_UA,
        maxTouchPoints: 5,
        coarsePointer: true,
      }),
    ).toBe(true);
  });

  it("uses the popup for desktop Chrome on macOS", () => {
    expect(
      shouldUseRedirectFlow({
        userAgent: DESKTOP_CHROME_UA,
        maxTouchPoints: 0,
        coarsePointer: false,
      }),
    ).toBe(false);
  });

  it("uses the popup for desktop Chrome on Windows", () => {
    expect(
      shouldUseRedirectFlow({
        userAgent: DESKTOP_WINDOWS_UA,
        maxTouchPoints: 0,
        coarsePointer: false,
      }),
    ).toBe(false);
  });

  it("does NOT treat a desktop touchscreen (fine pointer) as mobile", () => {
    // A Windows laptop with a touchscreen reports touch points but a FINE
    // pointer (mouse/trackpad is primary) — it must keep the popup flow.
    expect(
      shouldUseRedirectFlow({
        userAgent: DESKTOP_WINDOWS_UA,
        maxTouchPoints: 10,
        coarsePointer: false,
      }),
    ).toBe(false);
  });

  it("defaults to the popup flow when the environment is unknown (SSR-safe)", () => {
    expect(
      shouldUseRedirectFlow({
        userAgent: null,
        maxTouchPoints: null,
        coarsePointer: null,
      }),
    ).toBe(false);
  });

  it("is case-insensitive on the user-agent", () => {
    expect(
      shouldUseRedirectFlow({
        userAgent: "SOME-IPHONE-UA-IN-CAPS",
        maxTouchPoints: 0,
        coarsePointer: null,
      }),
    ).toBe(true);
  });
});

describe("startOAuthFlow", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("navigates full-page (no popup) when forced to redirect, stamping transport=redirect", () => {
    const navigate = vi.fn();
    const result = startOAuthFlow("/api/oauth/instagram?campaignId=c1", {
      forceRedirect: true,
      navigate,
    });

    expect(result).toEqual({ mode: "redirect" });
    expect(navigate).toHaveBeenCalledTimes(1);
    // The launcher is the only place that knows the true transport, so it
    // stamps it on the URL for the callback (separator is `&` — url already has
    // a query string).
    expect(navigate).toHaveBeenCalledWith(
      "/api/oauth/instagram?campaignId=c1&transport=redirect",
    );
  });

  it("opens a popup (and never navigates) on the desktop path, stamping transport=popup", () => {
    const navigate = vi.fn();
    const fakeWindow = {} as Window;
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue(fakeWindow as Window);

    const result = startOAuthFlow("/api/oauth/tiktok", {
      forceRedirect: false,
      navigate,
    });

    expect(result).toEqual({ mode: "popup", window: fakeWindow });
    expect(openSpy).toHaveBeenCalledTimes(1);
    // No existing query → separator is `?`.
    expect(openSpy.mock.calls[0]?.[0]).toBe("/api/oauth/tiktok?transport=popup");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("returns a popup result with a null handle when the browser blocks window.open", () => {
    // Desktop path but the popup got blocked — caller falls back to its
    // own watchdogs; it must still see mode 'popup' (not 'redirect').
    vi.spyOn(window, "open").mockReturnValue(null);
    const result = startOAuthFlow("/api/oauth/youtube", {
      forceRedirect: false,
    });
    expect(result).toEqual({ mode: "popup", window: null });
  });
});

/* ------------------------------------------------------------------ *
 * S5 — popup-BLOCKED desktop fallback (launchOAuthWithPopupFallback).
 *
 * Strict Windows Chrome/Edge return null from window.open. The old callers
 * armed no watchdogs on a null popup, leaving only the 90s spinner cap. This
 * helper converts a blocked popup into the same same-tab redirect flow mobile
 * uses, preserving the campaignId embedded in the URL.
 * ------------------------------------------------------------------ */
describe("launchOAuthWithPopupFallback", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("falls back to a same-tab redirect (campaignId preserved) when the popup is BLOCKED", () => {
    const navigate = vi.fn();
    // Desktop UA (jsdom default is not mobile), popup blocked → null.
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    const url = "/api/oauth/instagram?campaignId=c1";
    const result = launchOAuthWithPopupFallback(url, { navigate });

    // It tried the popup first…
    expect(openSpy).toHaveBeenCalledTimes(1);
    // …then, seeing null, navigated same-tab to the SAME url (campaignId intact)
    // now stamped transport=redirect so the callback emits a real 302.
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(`${url}&transport=redirect`);
    expect(result).toEqual({ mode: "redirect", blockedFallback: true });
  });

  it("returns the live popup unchanged when window.open succeeds (happy path, no navigation)", () => {
    const navigate = vi.fn();
    const fakeWindow = {} as Window;
    vi.spyOn(window, "open").mockReturnValue(fakeWindow);

    const result = launchOAuthWithPopupFallback(
      "/api/oauth/tiktok?campaignId=c9",
      { navigate },
    );

    expect(result).toEqual({ mode: "popup", window: fakeWindow });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("takes the mobile redirect path without ever opening a popup", () => {
    const navigate = vi.fn();
    const openSpy = vi.spyOn(window, "open");

    const url = "/api/oauth/facebook?campaignId=c3";
    const result = launchOAuthWithPopupFallback(url, {
      forceRedirect: true,
      navigate,
    });

    expect(result).toEqual({ mode: "redirect" });
    // Mobile path must not be marked as a blocked-popup fallback.
    expect((result as { blockedFallback?: boolean }).blockedFallback).toBeUndefined();
    expect(openSpy).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(`${url}&transport=redirect`);
  });
});

/* ------------------------------------------------------------------ *
 * popup_blocked_fallback telemetry.
 *
 * The branch was declared in OAUTH_FAILURE_BRANCHES and accepted by the sink,
 * but NOTHING in the app ever emitted it — so in production a blocked-popup
 * same-tab redirect was indistinguishable from an ordinary mobile redirect.
 * These tests pin that the beacon fires on EXACTLY that branch, with the right
 * payload, and on no other path. The mobile-redirect exclusion is deliberate,
 * not an oversight: it is the designed transport, not a degradation.
 * ------------------------------------------------------------------ */
describe("launchOAuthWithPopupFallback — popup_blocked_fallback beacon", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("beacons {popup_blocked_fallback, instagram, redirect} exactly once when the popup is BLOCKED", () => {
    const beacon = vi.fn();
    const navigate = vi.fn();
    vi.spyOn(window, "open").mockReturnValue(null);

    launchOAuthWithPopupFallback("/api/oauth/instagram?campaignId=c1", {
      navigate,
      beacon,
    });

    expect(beacon).toHaveBeenCalledTimes(1);
    const [endpoint, body] = beacon.mock.calls[0] as [string, string];
    expect(endpoint).toBe("/api/telemetry/oauth");
    expect(JSON.parse(body)).toEqual({
      branch: "popup_blocked_fallback",
      platform: "instagram",
      transport: "redirect",
    });
  });

  it("does NOT beacon on the live-popup happy path", () => {
    const beacon = vi.fn();
    vi.spyOn(window, "open").mockReturnValue({} as Window);

    launchOAuthWithPopupFallback("/api/oauth/tiktok", {
      navigate: vi.fn(),
      beacon,
    });

    expect(beacon).not.toHaveBeenCalled();
  });

  it("does NOT beacon on the mobile forceRedirect path (intended transport, not a fallback)", () => {
    const beacon = vi.fn();
    const openSpy = vi.spyOn(window, "open");

    launchOAuthWithPopupFallback("/api/oauth/youtube", {
      forceRedirect: true,
      navigate: vi.fn(),
      beacon,
    });

    expect(beacon).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("still redirects when the beacon transport throws — telemetry can never block a connect", () => {
    const navigate = vi.fn();
    vi.spyOn(window, "open").mockReturnValue(null);

    const result = launchOAuthWithPopupFallback("/api/oauth/instagram", {
      navigate,
      beacon: () => {
        throw new Error("beacon blocked by extension");
      },
    });

    expect(navigate).toHaveBeenCalledWith("/api/oauth/instagram?transport=redirect");
    expect(result).toEqual({ mode: "redirect", blockedFallback: true });
  });

  it("does not throw when no beacon is injected and the environment has no sendBeacon (jsdom)", () => {
    const navigate = vi.fn();
    vi.spyOn(window, "open").mockReturnValue(null);

    expect(() =>
      launchOAuthWithPopupFallback("/api/oauth/facebook", { navigate }),
    ).not.toThrow();
    expect(navigate).toHaveBeenCalledTimes(1);
  });
});

describe("oauthPlatformFromStartUrl", () => {
  it.each([
    ["/api/oauth/instagram", "instagram"],
    ["/api/oauth/tiktok?campaignId=c1", "tiktok"],
    ["/api/oauth/google-drive?campaignId=c1", "google-drive"],
    ["https://app.example.com/api/oauth/youtube?transport=popup", "youtube"],
    ["/api/oauth/INSTAGRAM", "instagram"],
  ])("maps %s → %s", (url, expected) => {
    expect(oauthPlatformFromStartUrl(url)).toBe(expected);
  });

  it.each([
    "/api/campaigns/abc",
    "/api/oauth/",
    // Over the 32-char slug cap — rejected rather than truncated into a log.
    `/api/oauth/${"a".repeat(33)}`,
  ])("returns null for %s (never free text)", (url) => {
    expect(oauthPlatformFromStartUrl(url)).toBeNull();
  });
});

/* ------------------------------------------------------------------ *
 * Transport stamping (Unit 4) — the launcher is the single choke point that
 * knows the true transport, so it stamps `?transport=` on the OAuth-start URL
 * for the callback. Every caller inherits correct stamping with zero changes.
 * ------------------------------------------------------------------ */
describe("startOAuthFlow — transport stamping", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses `?` when the URL has no query and `&` when it does (redirect)", () => {
    const navigate = vi.fn();
    startOAuthFlow("/api/oauth/youtube", { forceRedirect: true, navigate });
    expect(navigate).toHaveBeenCalledWith("/api/oauth/youtube?transport=redirect");

    navigate.mockClear();
    startOAuthFlow("/api/oauth/youtube?campaignId=c1&returnUrl=%2Faccounts", {
      forceRedirect: true,
      navigate,
    });
    expect(navigate).toHaveBeenCalledWith(
      "/api/oauth/youtube?campaignId=c1&returnUrl=%2Faccounts&transport=redirect",
    );
  });

  it("stamps transport=popup on the popup URL", () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue({} as Window);
    startOAuthFlow("/api/oauth/instagram?campaignId=c1", { forceRedirect: false });
    expect(openSpy.mock.calls[0]?.[0]).toBe(
      "/api/oauth/instagram?campaignId=c1&transport=popup",
    );
  });

  it("launchOAuthWithPopupFallback stamps popup on the attempt and redirect on the blocked fallback", () => {
    const navigate = vi.fn();
    // Popup blocked → null → fallback redirect.
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    launchOAuthWithPopupFallback("/api/oauth/tiktok", { navigate });
    // The popup attempt carried transport=popup…
    expect(openSpy.mock.calls[0]?.[0]).toBe("/api/oauth/tiktok?transport=popup");
    // …and the same-tab fallback carried transport=redirect.
    expect(navigate).toHaveBeenCalledWith("/api/oauth/tiktok?transport=redirect");
  });
});

/* ------------------------------------------------------------------ *
 * isPopupDefinitelyOpen — the 90s spinner cap's discriminator.
 *
 * Strict on purpose, and asymmetric: only a readable handle reporting
 * `closed === false` counts as open. Everything unknown falls through to
 * false. See the docblock on the helper for why each direction is required.
 * ------------------------------------------------------------------ */
describe("isPopupDefinitelyOpen", () => {
  it("is TRUE only for a readable handle reporting closed === false", () => {
    // The slow-consent case: the user is still on the PFM interstitial / Meta
    // login / reCAPTCHA / 2FA. The cap must NOT fire here — that would show a
    // red error for a connect that is about to succeed, and would count a live
    // popup in `connect_timeout`, poisoning the abandonment metric.
    expect(isPopupDefinitelyOpen({ closed: false } as unknown as Window)).toBe(
      true,
    );
  });

  it("is FALSE for a closed popup", () => {
    expect(isPopupDefinitelyOpen({ closed: true } as unknown as Window)).toBe(
      false,
    );
  });

  it("is FALSE for a null handle", () => {
    expect(isPopupDefinitelyOpen(null)).toBe(false);
  });

  it("is FALSE for a COOP-SEVERED handle whose .closed access throws", () => {
    // Deliberately opposite to `watchPopupClosed`, which treats an unreadable
    // handle as "not closed". Here "unknown" MUST resolve to false: a severed
    // handle that never emits an OAuth signal would otherwise pin the spinner
    // open indefinitely, defeating the backstop the cap exists to be.
    const severed = {
      get closed(): boolean {
        throw new Error("COOP-severed handle");
      },
    } as unknown as Window;
    expect(isPopupDefinitelyOpen(severed)).toBe(false);
  });

  it("is FALSE for a handle with no readable `closed` property", () => {
    // Strict `=== false`, so a handle that has lost the property is "unknown",
    // not "open".
    expect(isPopupDefinitelyOpen({} as unknown as Window)).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 * watchPopupClosed — the stuck-"Connecting…" fix.
 *
 * A popup handle whose `closed` flag we can flip on demand stands in for the
 * real WindowProxy. Fake timers drive the poll interval deterministically.
 * ------------------------------------------------------------------ */
describe("watchPopupClosed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Minimal WindowProxy stand-in with a mutable `closed` flag. */
  function makePopup(initialClosed = false): Window & { closed: boolean } {
    return { closed: initialClosed } as unknown as Window & { closed: boolean };
  }

  it("fires onClose when the popup is closed WITHOUT a success signal (the stuck-spinner bug)", () => {
    const popup = makePopup(false);
    const onClose = vi.fn();
    watchPopupClosed(popup, onClose, { intervalMs: 500 });

    // Popup still open across several ticks → the caller's spinner stays up.
    vi.advanceTimersByTime(1500);
    expect(onClose).not.toHaveBeenCalled();

    // User closes the popup without completing OAuth (cancel).
    popup.closed = true;
    vi.advanceTimersByTime(500);

    // The caller's reset callback fires so it can clear its loading state.
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("clears the poll interval once the popup closes (no leak, fires at most once)", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const popup = makePopup(true); // already closed on the first tick
    const onClose = vi.fn();
    watchPopupClosed(popup, onClose, { intervalMs: 500 });

    vi.advanceTimersByTime(500);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(clearSpy).toHaveBeenCalled();

    // Any further ticks must NOT re-fire — the interval was cleared.
    vi.advanceTimersByTime(5000);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("SUCCESS-THEN-CLOSE: a cancelled watcher never fires even if the popup later closes", () => {
    const popup = makePopup(false);
    const onClose = vi.fn();
    const dispose = watchPopupClosed(popup, onClose, { intervalMs: 500 });

    // A real OAuth success signal arrived → the caller disposes the watcher.
    dispose();

    // The popup then closes (the callback route closed it after signalling).
    popup.closed = true;
    vi.advanceTimersByTime(2000);

    // Must be ignored — the flow already completed via the success signal.
    expect(onClose).not.toHaveBeenCalled();
  });

  it("UNMOUNT MID-FLOW: the disposer stops polling so the interval never outlives the component", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const popup = makePopup(false);
    const onClose = vi.fn();
    const dispose = watchPopupClosed(popup, onClose, { intervalMs: 500 });

    dispose(); // component unmounts while the popup is still open
    expect(clearSpy).toHaveBeenCalled();

    popup.closed = true;
    vi.advanceTimersByTime(2000);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("IMMEDIATE CLOSE: fires once when the popup is already closed on the first tick", () => {
    const popup = makePopup(true);
    const onClose = vi.fn();
    watchPopupClosed(popup, onClose, { intervalMs: 500 });

    vi.advanceTimersByTime(2000);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("BLOCKED POPUP (null handle): never fires and the disposer is a safe no-op", () => {
    const onClose = vi.fn();
    const dispose = watchPopupClosed(null, onClose, { intervalMs: 500 });

    vi.advanceTimersByTime(5000);
    expect(onClose).not.toHaveBeenCalled();
    expect(() => dispose()).not.toThrow();
  });

  it("treats an unreadable (throwing) `closed` as still-open and keeps polling until it can read closed", () => {
    let throwing = true;
    const popup = {
      get closed(): boolean {
        if (throwing) throw new Error("Blocked a frame with origin (COOP)");
        return true;
      },
    } as unknown as Window;
    const onClose = vi.fn();
    watchPopupClosed(popup, onClose, { intervalMs: 500 });

    // While reads throw, the watcher must NOT spuriously fire (else it would
    // reset the caller's spinner mid-flow on a cross-origin hop).
    vi.advanceTimersByTime(1500);
    expect(onClose).not.toHaveBeenCalled();

    // Once the handle is readable again and reports closed, it fires once.
    throwing = false;
    vi.advanceTimersByTime(500);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("DOUBLE-CLICK / repeated closed reads: onClose fires only once", () => {
    const popup = makePopup(true);
    const onClose = vi.fn();
    // A single watcher must fire onClose only once no matter how many ticks
    // observe the popup closed (a double connect click makes two independent
    // watchers; the earlier one is disposed by the caller before the second).
    watchPopupClosed(popup, onClose, { intervalMs: 200 });
    vi.advanceTimersByTime(2000);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
