// @vitest-environment jsdom
/**
 * Accounts page — Connect-flow loading lifecycle.
 *
 * Regression guard for the user-reported bug: "when you connect account it
 * shows it loading but you still have to refresh for it to stop loading and
 * show all the videos." The root cause was that the /accounts page's
 * `startConnect` did NOT set the connecting spinner synchronously and had
 * none of the watchdogs the campaign page had — so if the OAuth completion
 * signal was delayed/dropped, nothing ever cleared the loading state or
 * re-fetched, and the user had to refresh.
 *
 * These tests lock the fixed behaviour:
 *   1. Clicking Connect shows the connecting placeholder IMMEDIATELY
 *      (synchronous spinner), before any OAuth signal arrives.
 *   2. The connecting spinner ALWAYS resolves — even when NO signal ever
 *      arrives — via the hard-cap watchdog. No infinite spinner.
 *   3. After a popup-close (the COOP / PFM-hosted-redirect case, where no
 *      postMessage/storage signal reaches the opener), the page polls,
 *      renders the connected account BEFORE its posts finish syncing, and
 *      keeps re-fetching until the post count lands — so videos appear
 *      without a manual refresh.
 *
 * The poll timings are mocked down to milliseconds (real timers) so the
 * full multi-phase loop runs fast; the real loop-decision helpers
 * (`shouldStopFeedPoll`, `nextStableCount`) are kept so termination is
 * exercised for real.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";

// --- Mocks ---------------------------------------------------------------

// `openOAuthPopupMock` returns the fake popup window (or null); the page now
// calls `startOAuthFlow`, which we mock to take the DESKTOP path (popup) so
// these existing watchdog/lifecycle tests keep exercising the popup flow.
// `forceRedirectMobile` flips it to the mobile redirect path for the mobile
// test below.
const openOAuthPopupMock = vi.fn();
let forceRedirectMobile = false;
const navigateMock = vi.fn();
// Partial mock: the LAUNCH entry points are stubbed so no real popup opens.
// Everything else — `watchPopupClosed` above all — stays REAL, because the
// popup-closed watchdog these tests exercise IS that helper. A hand-written
// full mock silently drops whatever the connect flow adopts next, which turns
// a missing export into an exception inside `runConnect` and a spinner that
// never clears for a reason unrelated to the behaviour under test.
vi.mock(import("@/lib/oauth-popup"), async (importOriginal) => ({
  ...(await importOriginal()),
  openOAuthPopup: (url: string) => openOAuthPopupMock(url),
  startOAuthFlow: (url: string) => {
    if (forceRedirectMobile) {
      navigateMock(url);
      return { mode: "redirect" as const };
    }
    return { mode: "popup" as const, window: openOAuthPopupMock(url) };
  },
  // Mirrors the real helper: mobile → redirect; a blocked popup (null window)
  // → same-tab redirect fallback; otherwise a live popup.
  launchOAuthWithPopupFallback: (url: string) => {
    if (forceRedirectMobile) {
      navigateMock(url);
      return { mode: "redirect" as const };
    }
    const win = openOAuthPopupMock(url);
    if (!win) {
      navigateMock(url);
      return { mode: "redirect" as const, blockedFallback: true };
    }
    return { mode: "popup" as const, window: win };
  },
  // Real semantics, not a stub: the 90s spinner cap consults this to tell a
  // still-open popup (user mid-consent) from an abandoned/severed one. Stubbing
  // it either way would make the cap tests vacuous.
  isPopupDefinitelyOpen: (popup: Window | null) => {
    try {
      return popup !== null && popup.closed === false;
    } catch {
      return false;
    }
  },
}));

// Mutable so a test can simulate landing on /accounts?success=<platform>
// after the mobile full-page OAuth redirect returns.
let searchParamsString = "";
// Memoized so repeated calls with an unchanged `searchParamsString` return
// the SAME URLSearchParams reference — real Next.js `useSearchParams()`
// does this too (it's stable across re-renders unless the URL actually
// changes). Without this, `new URLSearchParams(...)` on every call
// manufactures a fresh object reference every render; the page's
// `useEffect(..., [searchParams])` (components/accounts/AccountsContent.tsx) then sees a
// "changed" dependency on EVERY render and re-fires unconditionally —
// fetchAccounts() -> setAccounts() -> re-render -> new reference -> re-fire,
// forever. Real timers + `waitFor` mask this (a test only needs its
// condition to become true once; the background infinite loop doesn't
// visibly hang it), but anything that drives the render loop to a fully
// SETTLED/idle state — e.g. `act()` flushing fake timers, which loops until
// there's no more pending work — spins the CPU at 100% forever, which is
// exactly what surfaced this while writing the fake-timer unmount test
// below. This is a test-mock correctness fix, not a production change.
let cachedSearchParamsInput: string | null = null;
let cachedSearchParams: URLSearchParams | null = null;
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    if (cachedSearchParams === null || cachedSearchParamsInput !== searchParamsString) {
      cachedSearchParamsInput = searchParamsString;
      cachedSearchParams = new URLSearchParams(searchParamsString);
    }
    return cachedSearchParams;
  },
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: toastSuccess,
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

// framer-motion: render plain elements so animations don't interfere.
// A single stable component reused across renders — a `Proxy` `get` trap
// that manufactures a NEW component on every access hands React a different
// type each render, forcing a remount of everything below it (detaches any
// element reference a test is mid-interaction with, e.g. a captured modal
// button). See AccountsContent.connect-dropdown.test.tsx's mock docblock for
// the traced repro.
vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  const Stub = ReactMod.forwardRef(
    ({ children }: Record<string, unknown>, ref: unknown) =>
      ReactMod.createElement("div", { ref }, children as React.ReactNode),
  );
  return {
    motion: new Proxy({}, { get: () => Stub }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});


// Shrink the poll cadence + spinner cap to milliseconds so the full
// connect lifecycle runs fast under real timers. The actual loop-decision
// helpers are preserved so termination logic is genuinely exercised.
// NOTE: vi.mock is hoisted above all top-level consts, so the timing
// literals must be inlined inside the factory (referencing an outer const
// would throw "cannot access before initialization").
// Spy on the `connect_timeout` beacon so the cap's METRIC — not just its
// toast — is assertable. Hoisted so the mock factory below can close over it.
const reportConnectTimeoutSpy = vi.hoisted(() => vi.fn());

vi.mock("@/lib/oauth-connect-helpers", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/oauth-connect-helpers")
  >("@/lib/oauth-connect-helpers");
  return {
    ...actual,
    reportConnectTimeout: (...args: unknown[]) =>
      reportConnectTimeoutSpy(...args),
    CONNECT_POLL_INTERVAL_MS: 15,
    CONNECT_POPUP_CLOSED_GRACE_MS: 5,
    CONNECT_SPINNER_CAP_MS: 400,
    // Generous phase-2 budget so the feed-scrape poll doesn't exhaust
    // before the test bumps mediaCount — we want to observe the live
    // transition from "Syncing…" → settled, not a cap-driven stop.
    CONNECT_PHASE2_MAX_ATTEMPTS: 200,
  };
});

// Mirror of the mocked CONNECT_SPINNER_CAP_MS above — used only for the
// test-body waitFor timeout (must outlast the cap so we observe it fire).
const TEST_CAP_MS = 400;

// The default export was dropped when this became a modal body rather
// than a route (Auto Poster redesign, D5). Alias the NAMED export so the
// rest of the file — which renders `<AccountsPage />` — is unchanged.
import { AccountsContent as AccountsPage } from "@/components/accounts/AccountsContent";
// The MOCKED poll interval (15 ms, from the vi.mock factory above) — the
// fake-timer tests advance time in units of the component's real cadence.
import { CONNECT_POLL_INTERVAL_MS } from "@/lib/oauth-connect-helpers";

/**
 * Opens the "Connect account" dropdown and selects Instagram — the direct
 * replacement for this file's old `screen.getByText("Connect Instagram")`
 * button (collapsed into the dropdown per the owner's 2026-08-03 request).
 *
 * Uses `fireEvent.keyDown(trigger, { key: "Enter" })` rather than a
 * pointer-based open: Radix's `DropdownMenuTrigger` opens on `onPointerDown`
 * / `onKeyDown`, NOT `onClick` — a plain `fireEvent.click` never opens it.
 * Keyboard-driven open is also the one interaction path that stays
 * `act()`-synchronous under this file's fake-timer test, where a `userEvent`
 * pointer sequence would need its own timer-advance wiring.
 */
function openConnectMenuAndSelectInstagram() {
  const trigger = screen.getByTestId("connect-account-trigger");
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: /Instagram/i }));
}

interface AccountFixture {
  id: string;
  platform: string;
  username: string;
  platformUserId: string;
  provider: string;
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
  campaign: null;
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

function makeAccount(over: Partial<AccountFixture> = {}): AccountFixture {
  return {
    id: "acc_1",
    platform: "INSTAGRAM",
    username: "creator",
    platformUserId: "ig_1",
    provider: "POST_FOR_ME",
    tokenExpiresAt: null,
    createdAt: new Date("2026-05-01").toISOString(),
    tokenExpired: false,
    tokenExpiresInDays: null,
    cookieLinked: false,
    cookieExpired: false,
    cookieExpiresInDays: null,
    autoWarmup: false,
    hasProxy: false,
    campaignId: null,
    campaign: null,
    displayName: "Creator",
    profilePictureUrl: null,
    followersCount: 100,
    followsCount: 50,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageName: null,
    ...over,
  };
}

/**
 * Route-aware fetch mock. `accountsRef.current` is what /api/accounts
 * returns at any moment — tests mutate it to simulate the background feed
 * scrape landing posts over time.
 */
function installFetch(accountsRef: { current: AccountFixture[] }) {
  const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/user/plan")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ isPro: true }),
      } as unknown as Response);
    }
    if (url.includes("/api/accounts/sync-from-pfm")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ created: [], updated: [], total: 0 }),
      } as unknown as Response);
    }
    if (url.includes("/api/accounts")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(accountsRef.current),
        // safeJson (lib/safe-json.ts) reads the body via `.text()` first,
        // not `.json()` — a real Response supports both, mock must too.
        text: () => Promise.resolve(JSON.stringify(accountsRef.current)),
      } as unknown as Response);
    }
    if (url.includes("/api/campaigns")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve([]),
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

describe("Accounts page — connect-flow loading lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forceRedirectMobile = false;
    searchParamsString = "";
    cachedSearchParamsInput = null;
    cachedSearchParams = null;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    // Defensive: the fake-timer test below always restores real timers
    // itself (in a finally), but this is a second backstop so a mid-test
    // throw can never leak fake timers into a later test in this file (the
    // rest of this suite relies on real timers per the file's own docblock).
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /**
   * Start a connect for `platform`.
   *
   * The four per-platform buttons ("Connect Instagram" and friends) were
   * collapsed into ONE "Connect account" dropdown, so a connect is now two
   * steps: open the menu, then pick the platform. Every assertion in this file
   * is about what happens AFTER `startConnect` — the spinner lifecycle, the
   * polling, the abort wiring, the mapped failure copy — none of which changed.
   * Only the way the flow is entered did, so that is all this helper absorbs.
   *
   * Opened by KEYBOARD, not click: Radix's DropdownMenuTrigger opens on
   * `pointerdown`, and jsdom does not implement PointerEvent, so a plain
   * `fireEvent.click` on the trigger never opens the menu. Enter is a real
   * user path and Radix handles it.
   */
  async function startConnectVia(platform: RegExp | string) {
    const trigger = await screen.findByTestId("connect-account-trigger");
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: platform }));
  }

  it("shows the connecting spinner IMMEDIATELY on click (before any signal)", async () => {
    const accountsRef = { current: [] as AccountFixture[] };
    installFetch(accountsRef);
    // Popup never closes here → no popup-close watchdog fires.
    openOAuthPopupMock.mockReturnValue({ closed: false });

    render(<AccountsPage />);
    await startConnectVia(/instagram/i);
    // A warmed-up-account warning modal now interposes before OAuth — confirm it.
    fireEvent.click(screen.getByText(/I understand/i));

    // Synchronous: the placeholder card appears with no signal yet.
    expect(
      screen.getByText(/Connecting Instagram account/i),
    ).toBeInTheDocument();
    expect(openOAuthPopupMock).toHaveBeenCalledWith("/api/oauth/instagram");
  });

  it("ALWAYS clears the connecting spinner via the hard cap if no signal ever arrives", async () => {
    const accountsRef = { current: [] as AccountFixture[] };
    installFetch(accountsRef);
    // A COOP-SEVERED handle: reading `.closed` throws, so the opener cannot
    // prove the popup is still open. This is the population the cap exists for
    // — no OAuth signal will ever arrive and nothing else can clear the
    // spinner — so the cap must fall through and fire. (An OPEN popup is a
    // different case entirely; see the test below.)
    openOAuthPopupMock.mockReturnValue({
      get closed(): boolean {
        throw new Error("COOP-severed handle");
      },
    });

    render(<AccountsPage />);
    await startConnectVia(/instagram/i);
    // A warmed-up-account warning modal now interposes before OAuth — confirm it.
    fireEvent.click(screen.getByText(/I understand/i));
    expect(
      screen.getByText(/Connecting Instagram account/i),
    ).toBeInTheDocument();

    // No oauth signal, handle unreadable → only the hard cap can save us.
    // It must clear the spinner — no infinite spinner.
    await waitFor(
      () =>
        expect(
          screen.queryByText(/Connecting Instagram account/i),
        ).not.toBeInTheDocument(),
      { timeout: TEST_CAP_MS + 1_000 },
    );

    // …and it must SAY SO. Clearing the spinner in silence (the original
    // behaviour) put the page back exactly as it was before the click, with no
    // account and no explanation — the literal "I pressed connect and nothing
    // happened" report. The copy must be honest about uncertainty: at the cap
    // we cannot tell an abandoned connect from a successful one whose opener
    // COOP severed, so it must NOT assert failure.
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringContaining("didn't hear back from Instagram"),
      ),
    );
    const capMessage = toastError.mock.calls.at(-1)![0] as string;
    expect(capMessage).toContain("refresh this page");
    expect(capMessage.toLowerCase()).not.toContain("failed");

    // …and it must be COUNTABLE — this is the population the metric exists for.
    expect(reportConnectTimeoutSpy).toHaveBeenCalledWith("instagram");
  });

  it("does NOT fire the cap while the popup is provably still open — a slow consent is not an abandoned connect", async () => {
    const accountsRef = { current: [] as AccountFixture[] };
    installFetch(accountsRef);
    // Popup readable and OPEN: the user is still on the PFM interstitial /
    // Meta login / reCAPTCHA / 2FA. This routinely runs past the 90s cap and
    // is precisely the slow path the connect telemetry exists to observe.
    openOAuthPopupMock.mockReturnValue({ closed: false });

    render(<AccountsPage />);
    await startConnectVia(/instagram/i);
    fireEvent.click(screen.getByText(/I understand/i));
    expect(
      screen.getByText(/Connecting Instagram account/i),
    ).toBeInTheDocument();

    // Sit well past the cap with the popup still open.
    await new Promise((r) => setTimeout(r, TEST_CAP_MS + 250));

    // The spinner must SURVIVE: the attempt is visibly in flight, and the user
    // is about to finish. Clearing it here would put the page back exactly as
    // it was before the click while the consent screen is still up.
    expect(
      screen.getByText(/Connecting Instagram account/i),
    ).toBeInTheDocument();
    // No red error for a connect that has not failed...
    expect(toastError).not.toHaveBeenCalled();
    // ...and no `connect_timeout` beacon. Counting live popups would poison
    // the very metric that exists to size the abandonment population.
    expect(reportConnectTimeoutSpy).not.toHaveBeenCalled();
  });

  it("renders the account BEFORE posts finish syncing, then re-fetches until the count lands", async () => {
    // FAKE timers. Under real timers this raced the poll loop: while
    // mediaCount is still null the phase-2 poll reads count 0 every
    // CONNECT_POLL_INTERVAL_MS (mocked 15 ms), and two confirmed zeros
    // (CONNECT_STABLE_ZERO_TARGET) end the loop — about 45 ms after "Syncing…"
    // appears. On a loaded machine the test body lost that race: the loop took
    // the zero early exit BEFORE the test bumped mediaCount, "Syncing…" cleared
    // with no new fetch, and the call-count assertion read 11 vs 11. Fake time
    // only moves when the test advances it, so the count lands before the first
    // phase-2 poll, every run. `waitFor`/`findBy*` poll on real timers and
    // would hang here, so the DOM is asserted synchronously after each flush
    // (same pattern as the unmount test below).
    vi.useFakeTimers();
    try {
      const accountsRef = { current: [] as AccountFixture[] };
      const fetchMock = installFetch(accountsRef);
      openOAuthPopupMock.mockReturnValue({ closed: false });

      render(<AccountsPage />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        fireEvent.keyDown(screen.getByTestId("connect-account-trigger"), {
          key: "Enter",
        });
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("menuitem", { name: /instagram/i }));
      });
      // A warmed-up-account warning modal now interposes before OAuth — confirm it.
      await act(async () => {
        fireEvent.click(screen.getByText(/I understand/i));
      });
      expect(
        screen.getByText(/Connecting Instagram account/i),
      ).toBeInTheDocument();

      // The account row lands (still syncing: mediaCount null). The OAuth
      // completion signal (postMessage — the common happy path) drives
      // runConnectPolling, which surfaces it.
      accountsRef.current = [makeAccount({ mediaCount: null })];
      await act(async () => {
        fireEvent(
          window,
          new MessageEvent("message", {
            origin: window.location.origin,
            data: {
              type: "oauth_complete",
              platform: "instagram",
              success: true,
              ts: Date.now(),
            },
          }),
        );
        // Phase 1 finds the existing row off microtasks alone and parks in
        // phase 2's first sleep — no fake time has passed, so no phase-2 poll
        // has run yet.
        await vi.advanceTimersByTimeAsync(0);
      });

      // Account renders BEFORE its posts finish syncing — @handle visible.
      expect(screen.getByText("@creator")).toBeInTheDocument();
      // Phase 1 completes → the blocking "Connecting…" placeholder clears
      // (the account is no longer "connecting", just "syncing posts").
      expect(
        screen.queryByText(/Connecting Instagram account/i),
      ).not.toBeInTheDocument();
      // The "Syncing…" indicator (non-blocking, resolves on its own) is shown
      // on the post counter while the feed scrape lands posts — the account
      // is usable without a manual refresh while its feed catches up.
      expect(screen.getByText(/Syncing/i)).toBeInTheDocument();

      const callsBefore = fetchMock.mock.calls.length;

      // Background feed scrape lands posts.
      accountsRef.current = [makeAccount({ mediaCount: 12 })];

      // The page re-fetches on its own (no manual refresh) and the syncing
      // indicator resolves once the count stabilises → posts appear. Two equal
      // non-zero counts settle it (poll 1 seeds, poll 2 matches, poll 3 hits
      // CONNECT_STABLE_COUNT_TARGET); advance well past that, still far below
      // the phase-2 attempt cap and the 400 ms spinner cap.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CONNECT_POLL_INTERVAL_MS * 10);
      });
      expect(screen.queryByText(/Syncing/i)).not.toBeInTheDocument();
      expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore);
      expect(screen.getByText("@creator")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("MOBILE: full-page redirects to the OAuth route and never opens a popup", async () => {
    // The mobile breakage: window.open is blocked / its postMessage is severed
    // by COOP on iOS Safari, so the popup connect silently never completes. On
    // mobile the flow must navigate the whole page to the OAuth route instead.
    const accountsRef = { current: [] as AccountFixture[] };
    installFetch(accountsRef);
    forceRedirectMobile = true;

    render(<AccountsPage />);
    await startConnectVia(/instagram/i);
    // The warmup-warning modal interposes before OAuth — confirm to proceed.
    fireEvent.click(screen.getByText(/I understand/i));

    // It navigated the page to the OAuth route — no popup was opened.
    expect(navigateMock).toHaveBeenCalledWith("/api/oauth/instagram");
    expect(openOAuthPopupMock).not.toHaveBeenCalled();
  });

  it("stops polling (no more fetches) once the component unmounts mid-poll", async () => {
    // Regression guard for the CI unhandled-rejection class of bug:
    // `runConnectPolling`'s phase-2 loop had no mounted check, so when the
    // page unmounted mid-poll the loop kept sleeping + fetching +
    // setState-ing on a dead component (in CI this surfaced as a
    // `ReferenceError: window is not defined` during worker teardown,
    // because jsdom was torn down while the loop was still running).
    //
    // Driven ENTIRELY with fake timers (no real sleeps anywhere) — a
    // previous real-timer version of this test (a fixed-duration
    // `await new Promise((r) => setTimeout(r, 300))` after unmount) was
    // itself load-sensitive: under heavy CPU contention it observed a
    // nonzero number of extra fetches, which is exactly the flakiness this
    // suite exists to remove, not reproduce. Fake timers make "did anything
    // fire after unmount" a fact we control deterministically, not a race
    // against the machine's real clock. This test intentionally does NOT
    // use RTL's `waitFor` (which polls via a real `setTimeout` internally,
    // and would deadlock against faked timers) — it advances fake timers
    // explicitly and asserts on synchronous DOM/mock state instead, mirroring
    // __tests__/components/ReferenceVideoViewerTranscriptPolling.component.test.tsx's
    // established fake-timer pattern in this codebase.
    vi.useFakeTimers();
    try {
      const accountsRef = { current: [] as AccountFixture[] };
      const fetchMock = installFetch(accountsRef);
      openOAuthPopupMock.mockReturnValue({ closed: false });

      // Counts only the actual GET /api/accounts polling calls
      // `fetchAccounts()` makes — excludes /api/user/plan, /api/campaigns,
      // and /api/accounts/sync-from-pfm (which also contains the
      // "/api/accounts" substring) so the assertion isolates exactly the
      // calls the poll loop is responsible for.
      const accountsPollCalls = () =>
        fetchMock.mock.calls.filter((c) => {
          const url = typeof c[0] === "string" ? c[0] : c[0]?.toString();
          return url === "/api/accounts";
        }).length;

      const { unmount } = render(<AccountsPage />);
      // Flush the mount effect's fetch chains (microtasks resolve on their
      // own; this also lets React commit the resulting state).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // Inlined rather than using `startConnectVia`: this test runs on FAKE
      // timers, and that helper's `findBy*` queries poll on real timers, so
      // they never resolve here. Synchronous `getBy*` is correct under fake
      // timers — the menu renders in the same act() flush that opens it.
      await act(async () => {
        fireEvent.keyDown(screen.getByTestId("connect-account-trigger"), {
          key: "Enter",
        });
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("menuitem", { name: /instagram/i }));
      });
      await act(async () => {
        fireEvent.click(screen.getByText(/I understand/i));
      });

      // Land the account row (still syncing — mediaCount stays null forever
      // in this test, so phase 2's stable-count target is never reached and
      // the loop would otherwise keep running for the full mocked
      // CONNECT_PHASE2_MAX_ATTEMPTS × CONNECT_POLL_INTERVAL_MS = 3s).
      accountsRef.current = [makeAccount({ mediaCount: null })];
      await act(async () => {
        fireEvent(
          window,
          new MessageEvent("message", {
            origin: window.location.origin,
            data: {
              type: "oauth_complete",
              platform: "instagram",
              success: true,
              ts: Date.now(),
            },
          }),
        );
        // Phase 1 resolves off microtasks (no sleep needed to find an
        // already-existing account row), landing directly in phase 2 —
        // flush that chain.
        await vi.advanceTimersByTimeAsync(0);
      });

      // Confirms we actually reached phase 2 (the unbounded feed-scrape
      // poll) before unmounting — this is the scenario the original bug
      // report was about.
      expect(screen.getByText(/Syncing/i)).toBeInTheDocument();

      const atUnmount = accountsPollCalls();
      unmount();

      // Advance far past CONNECT_PHASE2_MAX_ATTEMPTS (mocked to 200) ×
      // CONNECT_POLL_INTERVAL_MS (mocked to 15ms) = 3,000ms of poll loop
      // lifetime — 20s of fake time gives the loop every opportunity to
      // fire additional iterations (and therefore additional fetches) if
      // its unmount guards were broken, regardless of what the real clock
      // or system load is doing.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });

      // Zero additional calls, whatever the machine is doing — not a range,
      // not a magic number, a delta against the exact count captured the
      // instant before unmount.
      expect(accountsPollCalls()).toBe(atUnmount);
    } finally {
      vi.useRealTimers();
    }
  });

  it("threads the mount-scoped AbortSignal into the mount effect's own fetchAccounts() calls (not just runConnectPolling's)", async () => {
    // Regression guard for the #745 follow-up: the mount effect makes TWO
    // of its own fetchAccounts() calls — one chained after
    // /api/accounts/sync-from-pfm resolves, one fired directly — neither of
    // which threaded the mount-scoped AbortSignal, unlike runConnectPolling's
    // calls. An in-flight request from either call site would previously
    // only be gated by the isMountedRef boolean check (which stops the JS
    // from acting on the response) rather than actually cancelled at the
    // network layer (which stops the browser from continuing to process a
    // request already in flight) — the exact class of bug #745 fixed for
    // runConnectPolling elsewhere in this file.
    const accountsRef = { current: [] as AccountFixture[] };
    const fetchMock = installFetch(accountsRef);
    openOAuthPopupMock.mockReturnValue({ closed: false });

    const { unmount } = render(<AccountsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("connect-account-trigger")).toBeInTheDocument(),
    );

    // Isolate the exact-match "/api/accounts" GETs the mount effect makes
    // (not /api/accounts/sync-from-pfm, /api/user/plan, or /api/campaigns).
    const accountsGetCalls = fetchMock.mock.calls.filter((c) => {
      const url = typeof c[0] === "string" ? c[0] : c[0]?.toString();
      return url === "/api/accounts";
    });
    // Both of the mount effect's own fetchAccounts() calls (the chained one
    // and the direct one) should have fired and landed by this point.
    expect(accountsGetCalls.length).toBeGreaterThanOrEqual(2);

    // Every one of those calls must carry the mount-scoped AbortSignal.
    for (const [, init] of accountsGetCalls) {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal?.aborted).toBe(false);
    }

    // Unmounting fires the SAME controller's .abort() (useLayoutEffect
    // cleanup) — the signal captured above (same object reference the
    // fetch call was made with) must now read as aborted.
    unmount();
    const [, firstInit] = accountsGetCalls[0];
    expect(firstInit?.signal?.aborted).toBe(true);
  });

  it("MOBILE return: detects ?success=<platform> on mount and surfaces the account without a refresh", async () => {
    // After the mobile full-page redirect, the OAuth callback lands the
    // browser back on /accounts?success=instagram. With no popup, the
    // postMessage/storage/focus signals never fired — the mount effect must
    // read the query param, toast success, and run the post-connect poll so
    // the freshly-connected account appears with no manual refresh.
    const accountsRef = { current: [makeAccount({ mediaCount: 7 })] };
    installFetch(accountsRef);
    searchParamsString = "success=instagram";

    render(<AccountsPage />);

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        "Instagram connected successfully!",
      ),
    );
    // The poll surfaces the account row from the fetch response.
    await waitFor(() =>
      expect(screen.getByText("@creator")).toBeInTheDocument(),
    );
    // No popup is involved on the return leg.
    expect(openOAuthPopupMock).not.toHaveBeenCalled();
  });

  /* -------------------------------------------------------------- *
   * post_for_me_failed — the toast must render MAPPED, platform-aware
   * copy for the bounded detail slug, never the raw "post_for_me_failed"
   * (or upstream) text (2026-07-20 root-cause fix: PFM's hosted OAuth
   * returning isSuccess=false with no reasonText entry showed the bare
   * slug verbatim).
   * -------------------------------------------------------------- */
  describe("post_for_me_failed — mapped, platform-aware copy (never the raw slug)", () => {
    it("MOBILE full-page return: Facebook + no_valid_accounts renders the Facebook-Page-specific guidance", async () => {
      const accountsRef = { current: [] as AccountFixture[] };
      installFetch(accountsRef);
      searchParamsString =
        "error=post_for_me_failed&detail=no_valid_accounts&platform=facebook";

      render(<AccountsPage />);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          expect.stringContaining("Facebook connection failed:"),
        ),
      );
      const [message] = toastError.mock.calls[0] as [string];
      expect(message).toContain("connectable Facebook Page");
      expect(message).not.toContain("post_for_me_failed");
      expect(message).not.toContain("no_valid_accounts");
    });

    it("MOBILE full-page return: Instagram + no_valid_accounts renders professional-account guidance", async () => {
      const accountsRef = { current: [] as AccountFixture[] };
      installFetch(accountsRef);
      searchParamsString =
        "error=post_for_me_failed&detail=no_valid_accounts&platform=instagram";

      render(<AccountsPage />);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          expect.stringContaining("Instagram connection failed:"),
        ),
      );
      const [message] = toastError.mock.calls[0] as [string];
      expect(message).toMatch(/Business or Creator/i);
      expect(message).not.toContain("post_for_me_failed");
    });

    it("MOBILE full-page return: TikTok + no_valid_accounts renders retry guidance", async () => {
      const accountsRef = { current: [] as AccountFixture[] };
      installFetch(accountsRef);
      searchParamsString =
        "error=post_for_me_failed&detail=no_valid_accounts&platform=tiktok";

      render(<AccountsPage />);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          expect.stringContaining("TikTok connection failed:"),
        ),
      );
      const [message] = toastError.mock.calls[0] as [string];
      expect(message).toContain("try connecting again");
      expect(message).not.toContain("post_for_me_failed");
    });

    it("MOBILE full-page return: detail=cancelled renders the neutral cancellation copy regardless of platform", async () => {
      const accountsRef = { current: [] as AccountFixture[] };
      installFetch(accountsRef);
      searchParamsString =
        "error=post_for_me_failed&detail=cancelled&platform=instagram";

      render(<AccountsPage />);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "Instagram connection failed: Connection was cancelled.",
        ),
      );
    });

    it("DESKTOP popup signal: success:false with platform+detail renders the SAME mapped copy as the mobile path", async () => {
      const accountsRef = { current: [] as AccountFixture[] };
      installFetch(accountsRef);
      openOAuthPopupMock.mockReturnValue({ closed: false });

      render(<AccountsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("connect-account-trigger")).toBeInTheDocument(),
      );

      fireEvent(
        window,
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: "oauth_complete",
            platform: "facebook",
            success: false,
            errorReason: "post_for_me_failed",
            detail: "no_valid_accounts",
            ts: Date.now(),
          },
        }),
      );

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          expect.stringContaining("Facebook connection failed:"),
        ),
      );
      const [message] = toastError.mock.calls[0] as [string];
      expect(message).toContain("connectable Facebook Page");
      expect(message).not.toContain("post_for_me_failed");
    });

    it("DESKTOP popup signal: an unmapped detail (or none) falls back to the generic retry copy, never the raw slug", async () => {
      const accountsRef = { current: [] as AccountFixture[] };
      installFetch(accountsRef);
      openOAuthPopupMock.mockReturnValue({ closed: false });

      render(<AccountsPage />);
      await waitFor(() =>
        expect(screen.getByTestId("connect-account-trigger")).toBeInTheDocument(),
      );

      fireEvent(
        window,
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: "oauth_complete",
            platform: "youtube",
            success: false,
            errorReason: "post_for_me_failed",
            detail: "generic",
            ts: Date.now(),
          },
        }),
      );

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "YouTube connection failed: That connection didn't complete. Please try connecting again.",
        ),
      );
    });
  });
});
