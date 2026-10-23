// @vitest-environment jsdom
/**
 * AccountsContent — the "Connect account" dropdown.
 *
 * Owner, 2026-08-03 (screenshot of four coloured per-platform buttons):
 * "instead of having each button be like a different platform, have one
 * dropdown that has a 'Connect to Instagram, TikTok, YouTube, etc.' When you
 * click on that it connects".
 *
 * THE TRAP this pins: every Connect button used to route through
 * `useConnectWithWarning` (`lib/hooks/useConnectWithWarning.ts`) before ever
 * touching OAuth — the warmed-up-account warning modal, fired on EVERY
 * connect-initiation, no suppression. Collapsing four buttons into one
 * dropdown must not create a shortcut around that gate. These tests exercise
 * the REAL hook + REAL warning modal (nothing here is mocked away), and only
 * fake the OAuth launch itself (`launchOAuthWithPopupFallback`) so no real
 * popup/network call happens.
 *
 * `ConnectWarmupWarningGate.component.test.tsx` already pins the hook's OWN
 * contract (fires every time, confirm runs once, cancel runs nothing) via a
 * bespoke harness. These tests are the OTHER half: that AccountsContent's new
 * dropdown items are actually WIRED to that gate, not a raw `runConnect`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("framer-motion", () => {
  const React = require("react");
  // IMPORTANT: cache one component PER TAG. A `Proxy` `get` trap that builds a
  // fresh arrow function on every access hands React a NEW component type on
  // every render that touches `<motion.div>` — React then tears down and
  // remounts the whole subtree each time (mount-effect fetches resolving is
  // enough to trigger it), detaching any element reference the test is
  // holding mid-interaction. Root-caused via a repro that logged
  // `document.body.contains(confirmBtn)` going false the instant after
  // `findByRole("dialog")` resolved — dozens of childList add/remove pairs on
  // the modal's container in a MutationObserver trace. A stable per-tag
  // component (mirrors `ConnectWarmupWarningGate.component.test.tsx`'s
  // `React.forwardRef` mock) fixes it.
  const stableTags: Record<string, unknown> = {};
  const makeTag = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      {
        get: (_t, tag: string) => (stableTags[tag] ??= makeTag(tag)),
      },
    ),
  };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

/** Records every URL the (faked) OAuth launcher was asked to open. */
const launchCalls: string[] = [];
// Partial mock: only the launcher is stubbed, so the OAuth URL is recorded
// instead of a real popup opening. `watchPopupClosed` and everything else stay
// REAL — a hand-written full mock silently loses whatever the connect flow
// starts using next, which is exactly how this file broke when the popup-close
// watchdog moved onto the shared helper.
vi.mock(import("@/lib/oauth-popup"), async (importOriginal) => ({
  ...(await importOriginal()),
  launchOAuthWithPopupFallback: (url: string) => {
    launchCalls.push(url);
    return { mode: "popup" as const, window: { closed: false } as Window };
  },
  isPopupDefinitelyOpen: () => true,
}));

import { AccountsContent } from "@/components/accounts/AccountsContent";

function installFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/user/plan")) {
      return { ok: true, json: async () => ({ isPro: false }) } as Response;
    }
    if (url.startsWith("/api/accounts/sync-from-pfm")) {
      return { ok: true, json: async () => ({}) } as Response;
    }
    if (url.startsWith("/api/accounts")) {
      return { ok: true, json: async () => [] } as Response;
    }
    if (url.startsWith("/api/campaigns")) {
      return { ok: true, json: async () => [] } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
}

const CONFIRM = "I understand, continue";

beforeEach(() => {
  launchCalls.length = 0;
  installFetch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderLoaded() {
  const user = userEvent.setup();
  render(<AccountsContent hideHeading />);
  const trigger = await screen.findByTestId("connect-account-trigger");
  return { user, trigger };
}

describe("the per-platform button row is gone", () => {
  it("renders none of the four old per-platform connect buttons", async () => {
    await renderLoaded();
    expect(
      screen.queryByRole("button", { name: /Connect Instagram/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Connect TikTok/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Connect YouTube/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Connect Facebook/i }),
    ).not.toBeInTheDocument();
  });

  it("renders exactly one 'Connect account' trigger instead", async () => {
    await renderLoaded();
    expect(
      screen.getByRole("button", { name: /Connect account/i }),
    ).toBeInTheDocument();
  });
});

describe("the dropdown offers all four platforms", () => {
  it("lists Instagram, TikTok, YouTube, and Facebook as menu items", async () => {
    const { user, trigger } = await renderLoaded();
    await user.click(trigger);
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: /Instagram/i })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /TikTok/i })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /YouTube/i })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Facebook/i })).toBeInTheDocument();
  });
});

describe("choosing a platform still goes through the warmup-warning gate", () => {
  it("does NOT open OAuth immediately — the warning modal fires first", async () => {
    const { user, trigger } = await renderLoaded();
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: /TikTok/i }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(launchCalls).toHaveLength(0);
  });

  it("confirming runs THAT platform's connect path (TikTok), not another's", async () => {
    const { user, trigger } = await renderLoaded();
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: /TikTok/i }));
    await user.click(screen.getByRole("button", { name: CONFIRM }));

    await waitFor(() => expect(launchCalls).toHaveLength(1));
    expect(launchCalls[0]).toContain("/api/oauth/tiktok");
  });

  it("selecting Facebook and confirming opens Facebook's OAuth route, not TikTok's", async () => {
    const { user, trigger } = await renderLoaded();
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: /Facebook/i }));
    await user.click(screen.getByRole("button", { name: CONFIRM }));

    await waitFor(() => expect(launchCalls).toHaveLength(1));
    expect(launchCalls[0]).toContain("/api/oauth/facebook");
  });

  it("cancelling the warning runs nothing", async () => {
    const { user, trigger } = await renderLoaded();
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: /Instagram/i }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(launchCalls).toHaveLength(0);
  });
});

describe("keyboard operability", () => {
  it("opens via Enter on the focused trigger, navigates with ArrowDown, and selects with Enter", async () => {
    const { user, trigger } = await renderLoaded();
    trigger.focus();
    await user.keyboard("{Enter}");

    const menu = await screen.findByRole("menu");
    expect(menu).toBeInTheDocument();

    // Radix roving focus lands on the first item on open; arrow down moves
    // to the second (TikTok), Enter selects it.
    await user.keyboard("{ArrowDown}{Enter}");

    // Selecting a menu item routes through the SAME gate as a mouse click.
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});
