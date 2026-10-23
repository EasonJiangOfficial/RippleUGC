// @vitest-environment jsdom
/**
 * Onboarding Step 6 (StepTour) — Google Drive connect popup lifecycle.
 *
 * NEGATIVE regression test for the stuck-"Connecting…" bug:
 * StepTour's Drive connect opened an OAuth popup and set a
 * "Waiting for Google… finish in the popup window." spinner, but NEVER
 * watched the popup for the user closing it and had NO spinner cap at all.
 * So if the user closed/cancelled the popup, no postMessage / focus signal
 * fired and the spinner spun forever.
 *
 * This test opens the popup, then CLOSES it without any success signal
 * (no postMessage, no window `focus` event) and asserts the spinner clears.
 * Against the pre-fix code it hangs forever → the assertion times out → the
 * test FAILS. With the `watchPopupClosed` fix wired into `handleConnectDrive`
 * it clears promptly → the test PASSES.
 *
 * Real timers are used so the util's real ~500ms `popup.closed` poll runs;
 * the fake popup's `closed` flag is flipped to simulate the user closing it.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// framer-motion: render plain elements so animations don't gate visibility.
// IMPORTANT: the per-tag component is CACHED so `motion.div` has a stable
// identity across renders — a fresh function per access makes React treat
// every re-render as a new element type and REMOUNT the subtree, detaching
// nodes between `findByRole` and `fireEvent.click`.
vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  const cache = new Map<PropertyKey, React.FC<{ children?: React.ReactNode }>>();
  return {
    motion: new Proxy(
      {},
      {
        get: (_target, key) => {
          let comp = cache.get(key);
          if (!comp) {
            comp = ({ children }: { children?: React.ReactNode }) =>
              ReactMod.createElement("div", {}, children);
            cache.set(key, comp);
          }
          return comp;
        },
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { StepTour } from "@/components/onboarding/StepTour";

type TourProps = React.ComponentProps<typeof StepTour>;
const campaign = { id: "camp_1", name: "Test Campaign" } as unknown as TourProps["campaign"];

/** Drive status endpoint: Pro + not yet linked → the Connect button shows. */
function installFetch() {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        // A genuinely paying account. 2026-08-15: StepTour's `canConnect` now
        // reads `softwareFeaturesAvailable`, not `proFeaturesAvailable` — Drive
        // auto-post moved into the "every software feature" bucket LITE also
        // gets (owner: "give LITE everything except boosted"), so
        // `proFeaturesAvailable` alone (which narrowed to VA seats) no longer
        // unlocks Connect. Both fields are set to what a real paying-PRO
        // server response looks like.
        json: () =>
          Promise.resolve({
            isPro: true,
            proFeaturesAvailable: true,
            softwareFeaturesAvailable: true,
            driveLinked: false,
          }),
      } as unknown as Response);
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({}),
    } as unknown as Response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("StepTour — Google Drive connect popup-close clears the spinner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("clears 'Waiting for Google…' when the user closes the popup without finishing", async () => {
    installFetch();
    // Fake popup we can 'close' by flipping `closed`.
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    const openSpy = vi.spyOn(window, "open").mockReturnValue(popup as Window);

    render(
      <StepTour
        campaign={campaign}
        onFinish={vi.fn()}
        finishing={false}
        onBack={vi.fn()}
      />,
    );

    // Jump to the Google Drive panel (panel rail buttons use the title as
    // their aria-label).
    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));

    // Once the Drive status loads (Pro + unlinked) the Connect button shows.
    const connectBtn = await screen.findByRole("button", {
      name: /Connect Google Drive/i,
    });
    fireEvent.click(connectBtn);

    // Popup opened + the waiting spinner is up.
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]?.[0]).toContain("/api/oauth/google-drive");
    expect(screen.getByText(/Waiting for Google/i)).toBeInTheDocument();

    // The user closes the popup WITHOUT completing OAuth — no postMessage,
    // no focus event. Only the popup-closed poller can save the spinner.
    popup.closed = true;

    await waitFor(
      () =>
        expect(
          screen.queryByText(/Waiting for Google/i),
        ).not.toBeInTheDocument(),
      { timeout: 3_000 },
    );
  });
});

/* ------------------------------------------------------------------ *
 * Brief item 3 — StepTour's Drive connect used openOAuthPopup with NO
 * fallback: a blocked popup left "Waiting for Google…" with no navigation.
 * It must now fall back to a same-tab redirect (transport=redirect).
 * ------------------------------------------------------------------ */
describe("StepTour — blocked Drive popup falls back to a same-tab redirect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("navigates same-tab with transport=redirect when window.open returns null", async () => {
    installFetch();
    const assignSpy = vi.fn();
    const realLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { ...realLocation, assign: assignSpy, href: realLocation.href },
    });
    vi.spyOn(window, "open").mockReturnValue(null); // popup blocked

    render(
      <StepTour
        campaign={campaign}
        onFinish={vi.fn()}
        finishing={false}
        onBack={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
    const connectBtn = await screen.findByRole("button", {
      name: /Connect Google Drive/i,
    });
    fireEvent.click(connectBtn);

    await waitFor(() => expect(assignSpy).toHaveBeenCalled());
    const navigated = String(assignSpy.mock.calls[0]?.[0]);
    expect(navigated).toContain("/api/oauth/google-drive");
    expect(navigated).toContain("transport=redirect");

    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: realLocation,
    });
  });
});

/* ------------------------------------------------------------------ *
 * Brief item 4 — StepTour listened on message + focus but NOT the
 * `storage`/oauth_signal event, so a Drive completion whose opener was
 * COOP-severed (or that the provider forced into a new tab) never reached this
 * tab. It must react to the cross-tab oauth_signal like every other surface.
 * ------------------------------------------------------------------ */
describe("StepTour — reacts to the cross-tab oauth_signal (storage) for Drive", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("clears 'Waiting for Google…' on an oauth_signal storage event (COOP / forced-new-tab)", async () => {
    installFetch();
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);

    render(
      <StepTour
        campaign={campaign}
        onFinish={vi.fn()}
        finishing={false}
        onBack={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Google Drive" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Connect Google Drive/i }),
    );
    expect(screen.getByText(/Waiting for Google/i)).toBeInTheDocument();

    // A same-origin oauth_signal arrives via localStorage (no postMessage, no
    // focus) — the only channel left when window.opener is COOP-severed.
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "oauth_signal",
        newValue: JSON.stringify({
          type: "oauth_complete",
          platform: "google-drive",
          success: false,
          errorReason: "google_drive_denied",
          ts: Date.now(),
        }),
      }),
    );

    await waitFor(
      () =>
        expect(
          screen.queryByText(/Waiting for Google/i),
        ).not.toBeInTheDocument(),
      { timeout: 3_000 },
    );
  });
});
