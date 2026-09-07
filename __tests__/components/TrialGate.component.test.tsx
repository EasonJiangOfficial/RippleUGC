// @vitest-environment jsdom
/**
 * TrialGate — fail-CLOSED behavior (BLOCKER 9), now with capped
 * exponential-backoff retry for transient plan-check failures.
 *
 * The gate checks /api/user/plan to decide whether to force a user to the
 * pricing-decision page. A plan-check FAILURE (network error, 5xx, 429) is
 * retried with the same capped backoff as lib/admin/use-admin-impersonation.ts
 * (500ms -> 8s cap, ~30s budget) before it is ever surfaced as an error — a
 * single bursty transient 500 must NOT wall off the whole app. Retry
 * exhaustion, or a DEFINITIVE non-retryable failure (401/403/404), still
 * renders the existing retry affordance, never the gated children. Only a
 * definitive successful check unblocks the user.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const mockReplace = vi.fn();
let currentPathname = "/dashboard";
let sessionUser = { role: "CREATOR", isCreatorEnabled: false };
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => currentPathname,
}));

// Authenticated creator (non-brand) — the only account type that is gated.
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: sessionUser }, status: "authenticated" }),
}));

vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => <div data-testid="spinner" />,
}));

import { TrialGate } from "@/components/layout/TrialGate";

const GATED = <div>gated content</div>;

const ok = (body: Record<string, unknown>) => ({
  ok: true,
  status: 200,
  json: async () => body,
});
const status = (code: number) => ({ ok: false, status: code });

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("<TrialGate /> — fail closed on plan-check failure", () => {
  beforeEach(() => {
    currentPathname = "/dashboard";
    sessionUser = { role: "CREATOR", isCreatorEnabled: false };
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does NOT render gated content while retries are in flight (network error), then shows the retry card once the budget is spent", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    vi.stubGlobal("fetch", fetchMock);

    render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);

    // Still retrying -- bare spinner, no error card, no gated content yet.
    expect(screen.getByTestId("spinner")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();

    // Spend the ~30s budget.
    await flush(31_500);

    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    // The paywall hole would be the gated content showing — it must NOT.
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
  });

  it("does NOT render gated content when the plan API returns a repeated 500, after exhausting retries", async () => {
    const fetchMock = vi.fn().mockResolvedValue(status(500));
    vi.stubGlobal("fetch", fetchMock);

    render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);
    await flush(31_500);

    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
    // Growing backoff means well under 30 attempts for a 30s/500ms-8s budget.
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    expect(fetchMock.mock.calls.length).toBeLessThan(15);
  });

  it("a transient 500 followed by a 200 retries once and renders gated content (no error card ever shown)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(status(500))
      .mockResolvedValueOnce(ok({ needsDecision: false }));
    vi.stubGlobal("fetch", fetchMock);

    render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();

    await flush(500); // base retry delay
    expect(screen.getByText("gated content")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("renders gated content after a successful retry following exhausted retries, and 'Try again' restarts with a fresh budget", async () => {
    let shouldFail = true;
    const fetchMock = vi.fn(async () => {
      if (shouldFail) return status(500);
      return ok({ needsDecision: false });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);
    await flush(31_500); // exhaust the full budget -> error card

    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
    const callsAtError = fetchMock.mock.calls.length;

    shouldFail = false; // server recovers
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush(0);

    // Fresh budget: the retry succeeds on its own first attempt, not by
    // resuming a stale cycle -- exactly one more call was made.
    expect(fetchMock.mock.calls.length).toBe(callsAtError + 1);
    expect(screen.getByText("gated content")).toBeInTheDocument();
  });

  it("renders gated content when the check succeeds with needsDecision=false (single fetch, no retries)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({ needsDecision: false }));
    vi.stubGlobal("fetch", fetchMock);

    render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);

    expect(screen.getByText("gated content")).toBeInTheDocument();

    // No retries fire after a definitive 2xx, even if time passes.
    await flush(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks (no gated content) and redirects when a decision is needed", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({ needsDecision: true }));
    vi.stubGlobal("fetch", fetchMock);

    render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);

    expect(mockReplace).toHaveBeenCalledWith("/pricing/decide");
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
  });

  it("a definitive 401 fails immediately with NO retry (unlike a 500)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(status(401));
    vi.stubGlobal("fetch", fetchMock);

    render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);

    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // No retry ever scheduled for a definitive 401.
    await flush(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("unmounting mid-backoff cancels the pending retry cleanly (no post-unmount state update)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(status(500));
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    unmount();

    // Advancing past the scheduled retry after unmount must not throw (no
    // "update on an unmounted component" warning) and must not fetch again.
    await flush(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalledWith(
      expect.stringContaining("not wrapped in act"),
    );
  });

  it("a pathname change mid-backoff cancels the stale cycle and restarts fresh", async () => {
    const fetchMock = vi.fn().mockResolvedValue(status(500));
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Navigate before the 500ms retry fires.
    currentPathname = "/other-page";
    rerender(<TrialGate>{GATED}</TrialGate>);
    await flush(0);

    // Only the new cycle's immediate attempt fires -- the stale timer from
    // the old cycle must not ALSO fire independently.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("spinner")).toBeInTheDocument();

    await flush(500);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});


describe("dual-account creator gate", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
  it("routes a dual brand owner from the creator dashboard to decide", async () => {
    vi.useFakeTimers(); currentPathname = "/dashboard";
    sessionUser = { role: "BRAND", isCreatorEnabled: true };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ needsDecision: true })));
    render(<TrialGate>{GATED}</TrialGate>); await flush();
    expect(mockReplace).toHaveBeenCalledWith("/pricing/decide");
  });
  it.each(["/brand/dashboard", "/community/roadmap", "/editor/jobs", "/va/dashboard", "/settings"])("leaves the brand/staff surface %s accessible", async pathname => {
    vi.useFakeTimers(); currentPathname = pathname;
    sessionUser = { role: "BRAND", isCreatorEnabled: true };
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    render(<TrialGate>{GATED}</TrialGate>); await flush();
    expect(fetcher).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.getByText("gated content")).toBeInTheDocument();
  });
});


describe("file-picker focus must not restart gated work", () => {
  beforeEach(() => {
    currentPathname = "/posts/create";
    sessionUser = { role: "CREATOR", isCreatorEnabled: false };
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the posting flow mounted while a focus recheck is in flight", async () => {
    let resolveFresh!: (value: ReturnType<typeof ok>) => void;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok({ needsDecision: false }))
      .mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveFresh = resolve;
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<TrialGate>{GATED}</TrialGate>);
    await flush(0);
    expect(screen.getByText("gated content")).toBeInTheDocument();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByText("gated content")).toBeInTheDocument();
    expect(screen.queryByTestId("spinner")).not.toBeInTheDocument();

    await act(async () => {
      resolveFresh(ok({ needsDecision: false }));
    });
    expect(screen.getByText("gated content")).toBeInTheDocument();
  });
});
