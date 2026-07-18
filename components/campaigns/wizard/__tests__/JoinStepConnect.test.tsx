// @vitest-environment jsdom
/**
 * JoinStepConnect — inline account connect at join-wizard step 5.
 *
 * Adversarial focus (the PR #900 fix round):
 *   P1-1 (baseline captured too late): a desktop popup's oauth_complete fires
 *        AFTER the callback already upserted the account. The account-id
 *        baseline must be captured at CLICK time (pre-launch) so the id-diff
 *        poll still detects an account upserted before polling starts; AND a
 *        VERIFIED success payload records the platform directly, independent of
 *        the id-diff.
 *   P2-3 (Continue enabled mid-connect): "Continue" must be DISABLED while a
 *        connect is in flight, so the creator can't build a finish payload
 *        missing the platform hint (→ permanent orphan).
 *   P2-2 (failure ejects from wizard): an OAuth failure returns ?error=<code>
 *        which must render an inline banner in the step (not eject to /accounts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// Bypass the warmup interstitial modal — call runConnect immediately on click.
vi.mock("@/lib/hooks/useConnectWithWarning", () => ({
  useConnectWithWarning: (runConnect: (p: string) => void) => ({
    requestConnect: runConnect,
    modalProps: {},
  }),
}));
vi.mock("@/components/accounts/ConnectWarmupWarningModal", () => ({
  ConnectWarmupWarningModal: () => null,
}));
// Desktop-popup launch: return a popup handle so the signal listeners are the
// path under test (never a same-tab redirect).
const mockWatchDispose = vi.fn();
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: () => ({
    mode: "popup" as const,
    window: { closed: false },
  }),
  watchPopupClosed: () => mockWatchDispose,
}));

import { JoinStepConnect } from "@/components/campaigns/wizard/JoinStepConnect";

type AccountRow = { id: string; platform: string; username: string };

/** Mutable server view of /api/accounts, flipped mid-test to model an upsert. */
let currentAccounts: AccountRow[] = [];

function installFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/accounts/sync-from-pfm")) {
      return { ok: true, json: async () => ({}) } as Response;
    }
    if (url.startsWith("/api/accounts")) {
      return {
        ok: true,
        json: async () => currentAccounts,
      } as Response;
    }
    return { ok: false, json: async () => ({}) } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function baseProps() {
  return {
    masterId: "master-1",
    justConnectedPlatform: null,
    initialError: null,
    onPersistBeforeRedirect: vi.fn(),
    onPlatformConnected: vi.fn(),
    onNext: vi.fn(),
    onBack: vi.fn(),
  };
}

beforeEach(() => {
  currentAccounts = [];
  mockWatchDispose.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("P1-1 — baseline captured pre-launch (id-diff detects an account upserted before polling)", () => {
  it("records the platform when a NEW account appears that predates poll start", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);

    // Let the mount reconcile settle (accountsRef seeded to []).
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    // Click Connect Instagram — baseline captured now (empty).
    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    // The account is upserted server-side BEFORE any signal/poll runs.
    currentAccounts = [
      { id: "ig-new", platform: "INSTAGRAM", username: "creator" },
    ];

    // An UNVERIFIED signal (window focus) drives the id-diff poll. Because the
    // baseline was captured pre-launch (empty), ig-new is detected as new.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("instagram"),
    );
  });

  it("records the platform from a VERIFIED oauth_complete payload directly", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect TikTok/i }),
    );

    // Verified success signal (postMessage) — the account may already be in the
    // baseline (upserted before the signal), so the direct record is what makes
    // finish attach it.
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "oauth_complete", platform: "tiktok", success: true },
        }),
      );
    });

    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("tiktok"),
    );
  });

  it("does NOT record on an explicit failure payload", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "oauth_complete", platform: "instagram", success: false },
        }),
      );
    });

    // Give any async poll a chance — nothing should record on failure.
    await new Promise((r) => setTimeout(r, 20));
    expect(props.onPlatformConnected).not.toHaveBeenCalled();
  });
});

describe("P2-3 — Continue is disabled while a connect is in flight", () => {
  it("disables Continue after Connect is clicked (popup path)", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    const continueBtn = screen.getByRole("button", { name: /^Continue$/i });
    expect(continueBtn).not.toBeDisabled();

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    expect(
      screen.getByRole("button", { name: /^Continue$/i }),
    ).toBeDisabled();
    expect(props.onNext).not.toHaveBeenCalled();
  });
});

describe("P2-2 — a returned connect error renders inline (no wizard eject)", () => {
  it("shows the mapped message for a post_for_me_failed return", async () => {
    installFetch();
    const props = { ...baseProps(), initialError: "post_for_me_failed" };
    render(<JoinStepConnect {...props} />);
    expect(
      await screen.findByText(/that connection didn't complete/i),
    ).toBeInTheDocument();
  });
});

describe("NEW-3 — a desktop-popup FAILURE carries errorReason into the inline banner", () => {
  it("postMessage {success:false,errorReason} renders the mapped error AND clears the spinner", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );
    // Connect in flight → Continue disabled (spinner up).
    expect(
      screen.getByRole("button", { name: /^Continue$/i }),
    ).toBeDisabled();

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: "oauth_complete",
            platform: "instagram",
            success: false,
            errorReason: "instagram_denied",
          },
        }),
      );
    });

    // The popup's reason is surfaced in the SAME inline banner the same-tab path
    // uses — not silently discarded.
    expect(
      await screen.findByText(/instagram authorization was denied/i),
    ).toBeInTheDocument();
    // Spinner cleared → Continue re-enabled; nothing recorded on failure.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled(),
    );
    expect(props.onPlatformConnected).not.toHaveBeenCalled();
  });

  it("storage-event {success:false,errorReason} renders the mapped error AND clears the spinner", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect TikTok/i }),
    );

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "oauth_signal",
          newValue: JSON.stringify({
            type: "oauth_complete",
            platform: "tiktok",
            success: false,
            errorReason: "tiktok_denied",
          }),
        }),
      );
    });

    expect(
      await screen.findByText(/tiktok authorization was denied/i),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled(),
    );
  });

  it("a failure payload WITHOUT errorReason just clears the spinner (no banner, unchanged)", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "oauth_complete", platform: "instagram", success: false },
        }),
      );
    });

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
