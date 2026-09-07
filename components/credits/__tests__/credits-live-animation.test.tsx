// @vitest-environment jsdom
/**
 * THE BALANCE MOVES, LIVE, AND IT COUNTS — the three triggers, at the readout.
 *
 * Owner, 2026-09-06: *"and that credits refresh when theyre spent refunded, and
 * bought with stripe"* / *"it needs to be live with an animatino"*.
 *
 * The three causes (a spend, a refund, a Stripe top-up) all arrive at the
 * readouts through ONE door — `notifyCreditsChanged()` → `CREDITS_CHANGED_EVENT`
 * → `useCreditBalance`'s re-read → `useCountUp`'s tween. Which is exactly why
 * this file drives the DOOR rather than three UI journeys: pinning the shared
 * seam once is what makes "a spend animates" and "a refund animates" the same
 * fact instead of three tests that can drift apart. The dispatch SITES are
 * pinned separately, next to the buttons that call them
 * (`components/posts/__tests__/post-edit-request-section.test.tsx` for the
 * create/withdraw/late-choice trio, `TopupReturnCelebration.test.tsx` for the
 * Stripe return leg).
 *
 * ═══ WHAT THIS PINS, AND WHY EACH ONE IS A REAL DEFECT ════════════════════
 *  1. THE FIGURE REACHES THE NEW NUMBER AT ALL. The bug the whole feature
 *     exists to close: the money was right and the DISPLAY was stale until a
 *     hard reload.
 *  2. IT PASSES THROUGH THE OLD NUMBER FIRST. A tween that starts at the
 *     PREVIOUS balance is the animation the owner asked for; one that starts
 *     anywhere else is not.
 *  3. IT NEVER COUNTS UP FROM ZERO ON MOUNT. `0 → 542` on every page load is
 *     noise, and worse, it renders figures the creator never held.
 *  4. `prefers-reduced-motion` LANDS IMMEDIATELY. Reduced motion means no
 *     tween — it must NEVER mean a frozen old number, which would be the stale
 *     readout again, wearing an accessibility setting as a costume.
 *
 * ⚠️ NOT VISUALLY VERIFIED. These are DOM assertions. Nobody looked at the
 * pixels; what is proven here is the sequence of values the node holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

import { CreditBalanceCard } from "@/components/credits/CreditBalanceCard";
import { SidebarCredits } from "@/components/credits/SidebarCredits";
import { CREDITS_CHANGED_EVENT } from "@/components/credits/credits-changed";

const METERED = {
  metered: true as const,
  plan: "MAX",
  monthlyAllotmentCredits: 100,
  postCostCredits: 0.5,
  editCostCredits: 4,
  accountStatus: "ACTIVE" as const,
  currentCycleKey: "2026-09",
  lowBalance: false,
};

/** What `/api/credits/balance` answers next. Moved between assertions. */
let served = 42;

const fetchMock = vi.fn(
  async () =>
    ({
      ok: true,
      status: 200,
      json: async () => ({ ...METERED, balanceCredits: served }),
      text: async () => JSON.stringify({ ...METERED, balanceCredits: served }),
    }) as unknown as Response,
);

/**
 * A HAND-DRIVEN ANIMATION CLOCK — `requestAnimationFrame` plus the
 * `performance.now()` the tween measures against, both under the test's
 * control, so the intermediate frames are OBSERVABLE rather than raced. jsdom's
 * rAF is a real timer, and without this the only two states a test can catch
 * are "before" and "after" — precisely the pair that cannot tell a tween from a
 * snap, which is the assertion this whole file exists to make.
 *
 * ⛔ NOT `vi.useFakeTimers()`. Testing Library's `waitFor` polls on a real
 * timer, and faking the whole clock deadlocks it — the suite hung rather than
 * failing, which is the worst way to learn this. Stubbing exactly the two
 * animation primitives leaves every other timer alone.
 */
let clock = 0;
let rafHandle = 0;
const rafCallbacks = new Map<number, FrameRequestCallback>();

/** Advance the animation clock by `ms` and flush the frames it owes. */
function frames(ms: number) {
  act(() => {
    clock += ms;
    const due = Array.from(rafCallbacks.values());
    rafCallbacks.clear();
    for (const cb of due) cb(clock);
  });
}

/** The number the creator can see, as a bare figure. */
const shown = (testId: string) =>
  Number(
    (screen.getByTestId(testId).textContent ?? "").replace(/[^0-9.]/g, ""),
  );

let reducedMotion = false;

beforeEach(() => {
  served = 42;
  reducedMotion = false;
  clock = 0;
  rafHandle = 0;
  rafCallbacks.clear();
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("performance", { ...performance, now: () => clock });
  vi.stubGlobal(
    "requestAnimationFrame",
    (cb: FrameRequestCallback) => {
      rafHandle += 1;
      rafCallbacks.set(rafHandle, cb);
      return rafHandle;
    },
  );
  vi.stubGlobal("cancelAnimationFrame", (h: number) => {
    rafCallbacks.delete(h);
  });
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: query.includes("prefers-reduced-motion") && reducedMotion,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Let the stubbed fetch's promise chain settle. No polling, so no real clock. */
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Mount and let the first `/api/credits/balance` read land. */
async function mountFetched(Component: () => React.ReactElement, testId: string) {
  render(<Component />);
  await settle();
  expect(screen.queryByTestId(testId)).toBeTruthy();
  return testId;
}

describe("the balance is live", () => {
  it("SPEND — the figure reaches the server's new, lower number without a reload", async () => {
    await mountFetched(
      () => <CreditBalanceCard balance={undefined} />,
      "credit-balance-amount",
    );
    expect(shown("credit-balance-amount")).toBe(42);

    // A send-to-editors debits 4. The server is the authority; the client is
    // told only that SOMETHING moved.
    served = 38;
    act(() => {
      window.dispatchEvent(new Event(CREDITS_CHANGED_EVENT));
    });
    await settle();

    frames(1000);
    expect(shown("credit-balance-amount")).toBe(38);
  });

  it("REFUND — and back up again, on the same door, with no remount", async () => {
    await mountFetched(
      () => <CreditBalanceCard balance={undefined} />,
      "credit-balance-amount",
    );
    served = 38;
    act(() => window.dispatchEvent(new Event(CREDITS_CHANGED_EVENT)));
    await settle();
    frames(1000);
    expect(shown("credit-balance-amount")).toBe(38);

    // The late-choice refund / the planner's deferred delete at commit.
    served = 42;
    act(() => window.dispatchEvent(new Event(CREDITS_CHANGED_EVENT)));
    await settle();
    frames(1000);
    expect(shown("credit-balance-amount")).toBe(42);
  });

  it("STRIPE — a large rise is TWEENED: it passes through the old number first, and never through 0", async () => {
    await mountFetched(
      () => <CreditBalanceCard balance={undefined} />,
      "credit-balance-amount",
    );
    expect(shown("credit-balance-amount")).toBe(42);

    // The webhook landed. `TopupReturnCelebration` polls until the balance
    // rises and then fires the same event.
    served = 542;
    act(() => window.dispatchEvent(new Event(CREDITS_CHANGED_EVENT)));
    await settle();

    // One frame in, it must have LEFT 42 and must not yet be at 542. That pair
    // is the whole difference between an animation and a swap.
    frames(16);
    const mid = shown("credit-balance-amount");
    expect(mid).toBeGreaterThan(42);
    expect(mid).toBeLessThan(542);

    frames(1000);
    expect(shown("credit-balance-amount")).toBe(542);
  });

  it("NEVER COUNTS UP FROM ZERO ON MOUNT — the first paint is the number itself", async () => {
    render(<CreditBalanceCard balance={undefined} />);
    await settle();
    expect(screen.queryByTestId("credit-balance-amount")).toBeTruthy();

    // The instant it exists it says 42 — no tween was scheduled at all, which
    // is stronger than "it ends at 42 eventually".
    expect(shown("credit-balance-amount")).toBe(42);
    expect(rafCallbacks.size).toBe(0);
  });

  it("REDUCED MOTION lands the NEW number immediately — never a frozen old one", async () => {
    reducedMotion = true;
    await mountFetched(
      () => <CreditBalanceCard balance={undefined} />,
      "credit-balance-amount",
    );

    served = 542;
    act(() => window.dispatchEvent(new Event(CREDITS_CHANGED_EVENT)));
    await settle();

    // No frames advanced. The figure is already correct, and nothing is owed.
    expect(shown("credit-balance-amount")).toBe(542);
    expect(rafCallbacks.size).toBe(0);
  });

  it("THE RAIL AGREES WITH THE CARD — both readouts land on the same server figure", async () => {
    await mountFetched(() => <SidebarCredits />, "sidebar-credits-amount");
    expect(shown("sidebar-credits-amount")).toBe(42);

    served = 38;
    act(() => window.dispatchEvent(new Event(CREDITS_CHANGED_EVENT)));
    await settle();
    frames(1000);
    expect(shown("sidebar-credits-amount")).toBe(38);
  });

  it("A PROVIDED BALANCE IS LEFT ALONE — the event must not make an owned readout self-fetch", async () => {
    render(<CreditBalanceCard balance={{ ...METERED, balanceCredits: 7 }} />);
    act(() => window.dispatchEvent(new Event(CREDITS_CHANGED_EVENT)));
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(shown("credit-balance-amount")).toBe(7);
  });
});
