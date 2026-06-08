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
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { shouldUseRedirectFlow, startOAuthFlow } from "@/lib/oauth-popup";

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

  it("navigates full-page (no popup) when forced to redirect", () => {
    const navigate = vi.fn();
    const result = startOAuthFlow("/api/oauth/instagram?campaignId=c1", {
      forceRedirect: true,
      navigate,
    });

    expect(result).toEqual({ mode: "redirect" });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/api/oauth/instagram?campaignId=c1");
  });

  it("opens a popup (and never navigates) on the desktop path", () => {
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
    expect(openSpy.mock.calls[0]?.[0]).toBe("/api/oauth/tiktok");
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
