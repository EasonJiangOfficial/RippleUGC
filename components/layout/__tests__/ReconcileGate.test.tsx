// @vitest-environment jsdom
/**
 * ReconcileGate — fail-CLOSED behavior, mirroring TrialGate.
 *
 * ReconcileGate consumes the SAME shared /api/user/plan payload TrialGate
 * fetches (lib/plan/use-plan-status's PlanStatusProvider, which TrialGate
 * mounts as this gate's ancestor in production) but applies its OWN decision
 * logic on `needsReconcile`. These tests exercise ReconcileGate directly by
 * wrapping it in its own PlanStatusProvider (the same composition TrialGate
 * uses), so the gate's retry/fail-closed behavior is verified independent of
 * TrialGate's.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const mockReplace = vi.fn();
let currentPathname = "/dashboard";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => currentPathname,
}));

let currentRole: string | undefined = "CREATOR";
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { role: currentRole } }, status: "authenticated" }),
}));

vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => <div data-testid="spinner" />,
}));

import { ReconcileGate } from "@/components/layout/ReconcileGate";
import { PlanStatusProvider } from "@/lib/plan/use-plan-status";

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

function renderGate() {
  return render(
    <PlanStatusProvider enabled>
      <ReconcileGate>{GATED}</ReconcileGate>
    </PlanStatusProvider>,
  );
}

describe("<ReconcileGate /> — fail closed on plan-check failure", () => {
  beforeEach(() => {
    currentPathname = "/dashboard";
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

  it("renders gated content when the check succeeds with needsReconcile=false (single fetch, no retries)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({ needsReconcile: false }));
    vi.stubGlobal("fetch", fetchMock);

    renderGate();
    await flush(0);

    expect(screen.getByText("gated content")).toBeInTheDocument();
    await flush(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks (no gated content) and redirects to /reconcile when over cap", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({ needsReconcile: true }));
    vi.stubGlobal("fetch", fetchMock);

    renderGate();
    await flush(0);

    expect(mockReplace).toHaveBeenCalledWith("/reconcile");
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
  });

  it("a transient 500 then 200 retries once and renders gated content", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(status(500))
      .mockResolvedValueOnce(ok({ needsReconcile: false }));
    vi.stubGlobal("fetch", fetchMock);

    renderGate();
    await flush(0);
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();

    await flush(500);
    expect(screen.getByText("gated content")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("repeated 500s exhaust retries and show the error card (fail closed), then 'Try again' restarts fresh", async () => {
    let shouldFail = true;
    const fetchMock = vi.fn(async () => {
      if (shouldFail) return status(500);
      return ok({ needsReconcile: false });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderGate();
    await flush(0);
    await flush(31_500);

    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText("gated content")).not.toBeInTheDocument();
    const callsAtError = fetchMock.mock.calls.length;

    shouldFail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush(0);

    expect(fetchMock.mock.calls.length).toBe(callsAtError + 1);
    expect(screen.getByText("gated content")).toBeInTheDocument();
  });

  it("a definitive 401 fails immediately with NO retry", async () => {
    const fetchMock = vi.fn().mockResolvedValue(status(401));
    vi.stubGlobal("fetch", fetchMock);

    renderGate();
    await flush(0);

    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await flush(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("BRAND accounts are never gated -- no fetch, gated content renders immediately", async () => {
    currentRole = "BRAND";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PlanStatusProvider enabled={false}>
        <ReconcileGate>{GATED}</ReconcileGate>
      </PlanStatusProvider>,
    );
    await flush(0);

    expect(screen.getByText("gated content")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the /reconcile chooser page itself is always reachable, even mid-retry", async () => {
    currentPathname = "/reconcile";
    const fetchMock = vi.fn().mockResolvedValue(status(500));
    vi.stubGlobal("fetch", fetchMock);

    renderGate();
    await flush(0);

    expect(screen.getByText("gated content")).toBeInTheDocument();
  });

  it("unmounting mid-backoff cancels the pending retry cleanly", async () => {
    const fetchMock = vi.fn().mockResolvedValue(status(500));
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = renderGate();
    await flush(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    unmount();

    await flush(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
