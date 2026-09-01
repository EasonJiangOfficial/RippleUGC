// @vitest-environment jsdom
/**
 * The Stripe top-up return, and specifically THE RACE.
 *
 * Stripe redirects the browser to `?topup=success`; the credits are posted by a
 * separate webhook. They are not ordered, so the case that actually happens in
 * production is: the creator lands, the balance has NOT moved yet, and it moves
 * a few seconds later. Before this component existed the app said nothing at
 * all on any of these paths, so somebody who had just paid saw an unchanged
 * number and concluded the payment had failed.
 *
 * The three outcomes are asserted separately because they are three different
 * promises to the buyer, and only one of them may name a figure.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { StrictMode } from "react";
import { render, cleanup, act } from "@testing-library/react";

const toast = {
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
};

vi.mock("@/lib/toast-context", () => ({
  useToast: () => toast,
}));

// The real Confetti animates through framer-motion for 2.5s. "Did it fire"
// is the requirement; the animation is `components/ui/Confetti.tsx`'s own test.
vi.mock("@/components/ui/Confetti", () => ({
  Confetti: ({ active }: { active: boolean }) => (
    <div data-testid="confetti" data-active={String(active)} />
  ),
}));

import { TopupReturnCelebration } from "@/components/credits/TopupReturnCelebration";
import { rememberTopup } from "@/components/credits/topup-return";

function meteredBalance(balanceCredits: number) {
  return {
    metered: true,
    plan: "PRO",
    balanceCredits,
    monthlyAllotmentCredits: 500,
    postCostCredits: 1,
    editCostCredits: 4,
    accountStatus: "ACTIVE",
    currentCycleKey: "2026-08",
    lowBalance: false,
  };
}

/** Answers `/api/credits/balance` with each balance in turn, last one sticking. */
function balanceSequence(...balances: number[]) {
  let i = 0;
  return vi.fn(async () => {
    const value = balances[Math.min(i, balances.length - 1)];
    i += 1;
    return {
      ok: true,
      json: async () => meteredBalance(value),
    } as unknown as Response;
  });
}

/** Runs the poll loop to completion under fake timers. */
async function drain(attempts: number) {
  for (let i = 0; i < attempts; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  toast.success.mockClear();
  toast.error.mockClear();
  toast.warning.mockClear();
  toast.info.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

describe("?topup=success", () => {
  it("waits out the race: no rise on the first read, a rise on a later one", async () => {
    window.history.replaceState({}, "", "/posts/create?topup=success");
    rememberTopup({ credits: 100, balanceBefore: 42 });
    // The webhook has not landed for the first two reads. This is the ordinary
    // production case, not an edge case.
    vi.stubGlobal("fetch", balanceSequence(42, 42, 142));

    render(<TopupReturnCelebration />);
    await drain(4);

    // It said "processing" while it did not know, and NEVER a figure.
    expect(toast.info).toHaveBeenCalledWith(
      "Payment received. Your credits are being added now.",
    );
    expect(toast.info.mock.calls[0][0]).not.toMatch(/\d/);
    // Then it named the real delta and the real new balance.
    expect(toast.success).toHaveBeenCalledWith(
      "100 credits added. Your balance is now 142 credits.",
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("confirms immediately when the webhook landed first, with no processing message", async () => {
    window.history.replaceState({}, "", "/posts/create?topup=success");
    rememberTopup({ credits: 25, balanceBefore: 8 });
    vi.stubGlobal("fetch", balanceSequence(33));

    render(<TopupReturnCelebration />);
    await drain(1);

    expect(toast.success).toHaveBeenCalledWith(
      "25 credits added. Your balance is now 33 credits.",
    );
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("fires the confetti when the credits land, and not before", async () => {
    window.history.replaceState({}, "", "/posts/create?topup=success");
    rememberTopup({ credits: 100, balanceBefore: 0 });
    vi.stubGlobal("fetch", balanceSequence(0, 100));

    const { getByTestId } = render(<TopupReturnCelebration />);
    expect(getByTestId("confetti").dataset.active).toBe("false");

    await drain(3);
    expect(getByTestId("confetti").dataset.active).toBe("true");
  });

  it("never claims the payment failed when the webhook is slow", async () => {
    window.history.replaceState({}, "", "/posts/create?topup=success");
    rememberTopup({ credits: 100, balanceBefore: 42 });
    vi.stubGlobal("fetch", balanceSequence(42));

    const { getByTestId } = render(<TopupReturnCelebration />);
    await drain(12);

    const last = toast.info.mock.calls.at(-1)?.[0] as string;
    expect(last).toBe(
      "Payment received. Your credits are taking longer than usual to arrive and will appear shortly.",
    );
    expect(last).toMatch(/Payment received/);
    expect(last).not.toMatch(/fail|error|problem|wrong/i);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    // No number it cannot back up, and no celebration against a stale balance.
    expect(getByTestId("confetti").dataset.active).toBe("false");
  });

  it("strips the param so a refresh does not re-fire the celebration", async () => {
    window.history.replaceState({}, "", "/posts/create?topup=success&foo=1");
    rememberTopup({ credits: 100, balanceBefore: 42 });
    vi.stubGlobal("fetch", balanceSequence(142));

    render(<TopupReturnCelebration />);
    await drain(1);

    expect(window.location.search).toBe("?foo=1");
  });

  it("announces the change so every other balance readout catches up", async () => {
    window.history.replaceState({}, "", "/posts/create?topup=success");
    rememberTopup({ credits: 100, balanceBefore: 42 });
    vi.stubGlobal("fetch", balanceSequence(142));
    const heard = vi.fn();
    window.addEventListener("ripple:credits-changed", heard);

    render(<TopupReturnCelebration />);
    await drain(1);

    window.removeEventListener("ripple:credits-changed", heard);
    expect(heard).toHaveBeenCalled();
  });
});

describe("a remount must not swallow the celebration", () => {
  /**
   * THE BUG THIS PINS, FOUND ON SCREEN IN THE DEV SERVER. The effect strips
   * `?topup` before it awaits anything (so a refresh cannot re-fire), which
   * means a mount that is cut off mid-await leaves the NEXT mount with no
   * param and nothing to do. Under React StrictMode that is every mount in
   * development, and any parent re-key reproduces it in production: the
   * creator paid and the app said nothing, which is the whole defect.
   */
  it("resumes after the param has already been stripped by an aborted mount", async () => {
    window.history.replaceState({}, "", "/posts/create?topup=success");
    rememberTopup({ credits: 100, balanceBefore: 42 });
    vi.stubGlobal("fetch", balanceSequence(142));

    render(
      <StrictMode>
        <TopupReturnCelebration />
      </StrictMode>,
    );
    await drain(2);

    expect(toast.success).toHaveBeenCalledWith(
      "100 credits added. Your balance is now 142 credits.",
    );
    // And exactly once: a resumed return is not a second celebration.
    expect(toast.success).toHaveBeenCalledTimes(1);
  });
});

describe("?topup=cancelled", () => {
  it("is calm, not an error, and reads no balance at all", async () => {
    window.history.replaceState({}, "", "/credits?topup=cancelled");
    const fetchMock = balanceSequence(42);
    vi.stubGlobal("fetch", fetchMock);

    const { getByTestId } = render(<TopupReturnCelebration />);
    await drain(1);

    expect(toast.info).toHaveBeenCalledWith(
      "Checkout cancelled. You have not been charged.",
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getByTestId("confetti").dataset.active).toBe("false");
    expect(window.location.search).toBe("");
  });
});

describe("no param", () => {
  it("does nothing on an ordinary page load", async () => {
    window.history.replaceState({}, "", "/posts/create");
    const fetchMock = balanceSequence(42);
    vi.stubGlobal("fetch", fetchMock);

    render(<TopupReturnCelebration />);
    await drain(1);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });
});
