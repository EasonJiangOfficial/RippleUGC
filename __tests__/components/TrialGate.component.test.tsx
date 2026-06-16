// @vitest-environment jsdom
/**
 * TrialGate — fail-CLOSED behavior (BLOCKER 9).
 *
 * The gate checks /api/user/plan to decide whether to force a user to the
 * pricing-decision page. A plan-check FAILURE (network error or non-2xx)
 * must NEVER unblock the user — that would be a paywall hole. These tests
 * assert the gate fails closed: it renders a retry affordance, not the
 * gated children, on error; and only renders children once the check
 * succeeds with needsDecision=false.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mockReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => "/dashboard",
}));

// Authenticated creator (non-brand) — the only account type that is gated.
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { role: "CREATOR" } }, status: "authenticated" }),
}));

vi.mock("@/components/ui/Spinner", () => ({
  Spinner: () => <div data-testid="spinner" />,
}));

import { TrialGate } from "@/components/layout/TrialGate";

const GATED = <div>gated content</div>;

describe("<TrialGate /> — fail closed on plan-check failure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does NOT render gated content when the plan fetch rejects (network error)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    render(<TrialGate>{GATED}</TrialGate>);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    });
    // The paywall hole would be the gated content showing — it must NOT.
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
  });

  it("does NOT render gated content when the plan API returns a non-2xx status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 500 } as unknown as Response),
    );

    render(<TrialGate>{GATED}</TrialGate>);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    });
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
  });

  it("renders gated content after a successful retry following an error", async () => {
    // Phase flag instead of mockRejectedValueOnce: the mount effect can fire
    // the plan check more than once (effect re-run / StrictMode), which would
    // consume the single "once" rejection and let a later call resolve —
    // intermittently skipping the error state this test depends on. Failing
    // every call until the retry click makes the error state deterministic.
    let shouldFail = true;
    const fetchMock = vi.fn(async () => {
      if (shouldFail) throw new Error("network down");
      return {
        ok: true,
        json: async () => ({ needsDecision: false }),
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TrialGate>{GATED}</TrialGate>);

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();

    shouldFail = false; // the retry (and any subsequent check) now succeeds
    await userEvent.click(retry);

    await screen.findByText("gated content");
  });

  it("renders gated content when the check succeeds with needsDecision=false", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ needsDecision: false }),
      } as unknown as Response),
    );

    render(<TrialGate>{GATED}</TrialGate>);

    await waitFor(() => {
      expect(screen.getByText("gated content")).toBeInTheDocument();
    });
  });

  it("blocks (no gated content) and redirects when a decision is needed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ needsDecision: true }),
      } as unknown as Response),
    );

    render(<TrialGate>{GATED}</TrialGate>);

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/pricing/decide");
    });
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
  });
});
