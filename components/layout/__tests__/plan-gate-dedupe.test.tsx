// @vitest-environment jsdom
/**
 * TrialGate + ReconcileGate dedupe (resilience fix, 2026-07-11).
 *
 * Before this fix, TrialGate and ReconcileGate each fetched
 * GET /api/user/plan independently every navigation -- doubling load on a
 * route already suffering bursty transient 500s. TrialGate now owns the
 * single PlanStatusProvider (lib/plan/use-plan-status) and ReconcileGate,
 * always rendered as TrialGate's descendant in AppLayout, reads the SAME
 * resolved payload with zero extra network calls. These tests exercise the
 * real nested composition AppLayout uses:
 *   <TrialGate><ReconcileGate>{children}</ReconcileGate></TrialGate>
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";

const mockReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => "/dashboard",
}));

let currentRole: string | undefined = "CREATOR";
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { role: currentRole } }, status: "authenticated" }),
}));

vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => <div data-testid="spinner" />,
}));

import { TrialGate } from "@/components/layout/TrialGate";
import { ReconcileGate } from "@/components/layout/ReconcileGate";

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

function renderTree() {
  return render(
    <TrialGate>
      <ReconcileGate>{GATED}</ReconcileGate>
    </TrialGate>,
  );
}

describe("TrialGate + ReconcileGate — single shared plan fetch per navigation", () => {
  beforeEach(() => {
    currentRole = "CREATOR";
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ONE fetch serves both gates when both pass (needsDecision=false, needsReconcile=false)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(ok({ needsDecision: false, needsReconcile: false }));
    vi.stubGlobal("fetch", fetchMock);

    renderTree();
    await flush(0);

    expect(screen.getByText("gated content")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ONE fetch serves both gates when TrialGate blocks (needsDecision=true) -- ReconcileGate never even mounts to double-fetch", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({ needsDecision: true, needsReconcile: true }));
    vi.stubGlobal("fetch", fetchMock);

    renderTree();
    await flush(0);

    expect(mockReplace).toHaveBeenCalledWith("/pricing/decide");
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ONE fetch serves both gates when TrialGate passes but ReconcileGate blocks (needsDecision=false, needsReconcile=true)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(ok({ needsDecision: false, needsReconcile: true }));
    vi.stubGlobal("fetch", fetchMock);

    renderTree();
    await flush(0);

    expect(mockReplace).toHaveBeenCalledWith("/reconcile");
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
    // The critical dedupe assertion: ReconcileGate did NOT issue its own
    // second fetch to reach this decision -- it read TrialGate's payload.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a retried-then-successful fetch (500 -> 200) still serves both gates from ONE underlying cycle", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(status(500))
      .mockResolvedValueOnce(ok({ needsDecision: false, needsReconcile: false }));
    vi.stubGlobal("fetch", fetchMock);

    renderTree();
    await flush(0);
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();

    await flush(500);
    expect(screen.getByText("gated content")).toBeInTheDocument();
    // Exactly 2 calls total (1 failed + 1 retry) for the WHOLE tree, not 4
    // (which is what independent per-gate fetching would have produced).
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("BRAND accounts: neither gate fetches", async () => {
    currentRole = "BRAND";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    renderTree();
    await flush(0);

    expect(screen.getByText("gated content")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
