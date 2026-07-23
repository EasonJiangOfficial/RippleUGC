// @vitest-environment jsdom
/**
 * Onboarding Step 5 (StepAccounts) — connect popup lifecycle.
 *
 * NEGATIVE regression test for the stuck-"Connecting…" bug:
 * StepAccounts set a "Connecting… finish in the popup window." spinner on
 * click and opened an OAuth popup, but never watched the popup for the user
 * closing it — the ONLY things that could clear the spinner were an OAuth
 * completion signal (postMessage / storage / focus) or the 90s hard cap. If
 * the user closed/cancelled the popup and focus never returned to the tab,
 * the spinner hung for the full 90s.
 *
 * This test opens the popup, then CLOSES it with NO success signal and NO
 * `focus` event, and asserts the spinner clears well within the 90s cap.
 * Against the pre-fix code nothing clears it in that window → the assertion
 * times out → the test FAILS. With the `watchPopupClosed` fix wired into
 * `runConnect` the spinner resets promptly → the test PASSES.
 *
 * Real timers are used so the util's real ~500ms `popup.closed` poll runs;
 * the fake popup's `closed` flag is flipped to simulate the user closing it.
 * The warmed-up-account warning modal is confirmed the same way the accounts
 * page test does ("I understand, continue"). `startOAuthFlow` /
 * `watchPopupClosed` are NOT mocked — only `window.open` is spied so the real
 * desktop popup path + the real close-poller run.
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

import { StepAccounts } from "@/components/onboarding/StepAccounts";

type StepProps = React.ComponentProps<typeof StepAccounts>;
const campaign = { id: "camp_1", name: "Test Campaign" } as unknown as StepProps["campaign"];

/** Campaign GET returns no connected accounts; PFM reconcile is a no-op. */
function installFetch() {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/accounts/sync-from-pfm")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ created: [], updated: [], total: 0 }),
      } as unknown as Response);
    }
    if (url.includes("/api/campaigns/")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ connectedAccounts: [] }),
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

describe("StepAccounts — connect popup-close resets the connecting spinner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("clears the 'Connecting…' spinner when the user closes the popup without finishing", async () => {
    installFetch();
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    const openSpy = vi.spyOn(window, "open").mockReturnValue(popup as Window);

    render(
      <StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />,
    );

    // Start the Instagram connect → warmed-up-account warning interposes.
    fireEvent.click(
      await screen.findByRole("button", { name: /Connect Instagram/i }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /I understand/i }),
    );

    // Desktop popup opened + the synchronous "Connecting…" spinner is up.
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]?.[0]).toContain("/api/oauth/instagram");
    expect(screen.getByText(/finish in the popup window/i)).toBeInTheDocument();

    // The user closes the popup WITHOUT completing OAuth — no postMessage,
    // no storage, no focus event. Only the popup-closed poller can clear it
    // before the 90s cap.
    popup.closed = true;

    await waitFor(
      () =>
        expect(
          screen.queryByText(/finish in the popup window/i),
        ).not.toBeInTheDocument(),
      { timeout: 3_000 },
    );
  });
});

/* ------------------------------------------------------------------ *
 * Brief item 3 — StepAccounts was the one entry point still calling
 * startOAuthFlow with NO blocked-popup fallback: a blocked desktop popup
 * (window.open → null) armed nothing and did nothing ("nothing happens").
 * It must now use launchOAuthWithPopupFallback like every other surface,
 * falling back to a same-tab redirect (stamped transport=redirect).
 * ------------------------------------------------------------------ */
describe("StepAccounts — blocked desktop popup falls back to a same-tab redirect", () => {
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
    // jsdom's location.assign is non-configurable — swap the whole location.
    const assignSpy = vi.fn();
    const realLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: { ...realLocation, assign: assignSpy, href: realLocation.href },
    });
    vi.spyOn(window, "open").mockReturnValue(null); // desktop popup blocked

    render(
      <StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Connect Instagram/i }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /I understand/i }),
    );

    await waitFor(() => expect(assignSpy).toHaveBeenCalled());
    const navigated = String(assignSpy.mock.calls[0]?.[0]);
    expect(navigated).toContain("/api/oauth/instagram");
    expect(navigated).toContain("campaignId=camp_1");
    expect(navigated).toContain("transport=redirect");

    Object.defineProperty(window, "location", {
      configurable: true,
      writable: true,
      value: realLocation,
    });
  });
});
