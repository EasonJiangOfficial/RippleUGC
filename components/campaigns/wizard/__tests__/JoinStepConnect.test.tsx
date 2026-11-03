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
import { render, screen, waitFor, act, fireEvent } from "@testing-library/react";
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
// Desktop-popup launch: return a SHARED mutable popup handle so the signal
// listeners are the path under test (never a same-tab redirect), AND tests can
// flip `popup.closed` + fire the popup-close watcher to exercise the pending
// lifecycle (rules 1-3). Both names are `mock*`-prefixed so vitest's mock
// hoisting allows the factory to reference them.
const mockWatchDispose = vi.fn();
const mockPopup: {
  handle: { closed: boolean };
  onClose: (() => void) | null;
} = { handle: { closed: false }, onClose: null };
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: () => ({
    mode: "popup" as const,
    window: mockPopup.handle,
  }),
  watchPopupClosed: (_popup: unknown, onClose: () => void) => {
    mockPopup.onClose = onClose;
    return mockWatchDispose;
  },
}));

/** Simulate the user closing the OAuth popup: flip `.closed`, then fire the watcher. */
function firePopupClose() {
  mockPopup.handle.closed = true;
  mockPopup.onClose?.();
}

/**
 * Simulate a COOP-severed / cross-origin popup handle whose `.closed` getter
 * THROWS on read (R5-NEW-1). watchPopupClosed explicitly supports this case, and
 * the conservative isPopupOpen treats a throwing handle as "still open" — but the
 * 90s cap's STRICT check (isPopupDefinitelyOpen) must NOT, so it still fires.
 * Defined as a getter-only property on the live handle popupRef points to.
 */
function makePopupClosedThrow() {
  Object.defineProperty(mockPopup.handle, "closed", {
    configurable: true,
    get() {
      throw new Error("COOP severed: cross-origin popup handle");
    },
  });
}

import { JoinStepConnect } from "@/components/campaigns/wizard/JoinStepConnect";

type AccountRow = {
  id: string;
  platform: string;
  username: string;
  // /api/accounts returns the creator's WHOLE account list with the campaign
  // each row is bound to. Step 5 needs that to tell "free, this campaign can
  // adopt it" apart from "already posting for another campaign" — the exact
  // conflation the owner hit ("it loaded accounts from other campaigns").
  campaignId?: string | null;
  campaign?: { id: string; name: string } | null;
  trackingOnly?: boolean;
};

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
    // Step 5 now reports the accounts the joiner PICKED (the finish-commit's
    // primary attach instruction) alongside the platform hint.
    onSelectedAccountIdsChange: vi.fn(),
    onNext: vi.fn(),
    onBack: vi.fn(),
  };
}

beforeEach(() => {
  currentAccounts = [];
  mockWatchDispose.mockClear();
  // Reassign the WHOLE handle (not just `.closed = false`): a prior test may have
  // redefined `.closed` as a getter-only throwing property (makePopupClosedThrow),
  // and assigning to a getter-only prop throws in strict mode. A fresh object each
  // test is equivalent for every other test (each launch reads mockPopup.handle).
  mockPopup.handle = { closed: false };
  mockPopup.onClose = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("JoinStepConnect · four platforms (owner, 2026-08)", () => {
  it("renders Instagram, TikTok, Facebook, and YouTube connect cards", async () => {
    installFetch();
    render(<JoinStepConnect {...baseProps()} />);

    expect(
      await screen.findByRole("button", { name: /Connect Instagram/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect TikTok/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect Facebook/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect YouTube/i }),
    ).toBeInTheDocument();
  });

  it("deal copy names all four platforms' destination as a deal, not a campaign", async () => {
    installFetch();
    render(<JoinStepConnect {...baseProps()} />);

    expect(
      await screen.findByText(/Pick which of your accounts this deal posts from/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/this campaign posts from/i)).toBeNull();
  });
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

  it("a SAME-TAB restore carrying initialErrorPlatform/initialErrorDetail renders the SAME platform-aware copy the desktop-popup path gets (not the generic fallback)", async () => {
    // The Post-For-Me callback's failure redirect appends platform=/detail=
    // alongside error= (app/api/oauth/post-for-me/callback/route.ts); the
    // parent wizard page threads them through as these two props.
    installFetch();
    const props = {
      ...baseProps(),
      initialError: "post_for_me_failed",
      initialErrorPlatform: "facebook",
      initialErrorDetail: "no_valid_accounts",
    };
    render(<JoinStepConnect {...props} />);
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent(/connectable Facebook Page/i);
    expect(banner).not.toHaveTextContent(/^That connection didn't complete/i);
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

  it("postMessage {success:false,errorReason:post_for_me_failed,platform,detail} renders the SAME platform-aware copy the same-tab restore gets (mirrors AccountsConnectFlow's DESKTOP popup signal test)", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Facebook/i }),
    );
    expect(
      screen.getByRole("button", { name: /^Continue$/i }),
    ).toBeDisabled();

    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: "oauth_complete",
            platform: "facebook",
            success: false,
            errorReason: "post_for_me_failed",
            detail: "no_valid_accounts",
          },
        }),
      );
    });

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent(/connectable Facebook Page/i);
    expect(banner).not.toHaveTextContent(/^That connection didn't complete/i);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled(),
    );
    expect(props.onPlatformConnected).not.toHaveBeenCalled();
  });
});

describe("D3 — a failure signal with NO pending connect is ignored (no misleading banner)", () => {
  it("an unrelated same-origin failure while nothing is pending changes NOTHING", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    // No Connect was clicked here → pendingRef is false. Capture the before-state.
    const continueBefore = screen.getByRole("button", { name: /^Continue$/i });
    expect(continueBefore).not.toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // An unrelated OAuth popup elsewhere in the app posts a failure to this
    // same-origin window while step 5 is merely mounted.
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
    // And via the storage channel too.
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

    // Give any async handler a beat.
    await new Promise((r) => setTimeout(r, 20));

    // Guard held: NO banner painted, Continue still enabled, nothing recorded.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Continue$/i }),
    ).not.toBeDisabled();
    expect(props.onPlatformConnected).not.toHaveBeenCalled();
  });
});

describe("D2 — trial_recycled plan-downgrade notice surfaces in the wizard (never silent)", () => {
  it("same-tab return with initialNotice renders the NON-BLOCKING (non-error) banner", async () => {
    installFetch();
    const props = { ...baseProps(), initialNotice: "trial_recycled" };
    render(<JoinStepConnect {...props} />);

    const notice = await screen.findByTestId("connect-notice");
    expect(notice).toHaveTextContent(/your free trial doesn't carry over/i);
    // Owner, 2026-10-23: "there is no free tier" — never name a Free plan.
    expect(notice).toHaveTextContent(/Choose Lite, Pro or Max/);
    expect(notice).not.toHaveTextContent(/free plan/i);
    // Distinct from the error banner: role=status, NOT role=alert.
    expect(notice).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("popup postMessage success carrying notice renders the banner", async () => {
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
          data: {
            type: "oauth_complete",
            platform: "instagram",
            success: true,
            notice: "trial_recycled",
          },
        }),
      );
    });

    const notice = await screen.findByTestId("connect-notice");
    expect(notice).toHaveTextContent(/your free trial doesn't carry over/i);
    // Success path still records the platform.
    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("instagram"),
    );
  });

  it("popup storage-event success carrying notice renders the banner", async () => {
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
            success: true,
            notice: "trial_recycled",
          }),
        }),
      );
    });

    const notice = await screen.findByTestId("connect-notice");
    expect(notice).toHaveTextContent(/your free trial doesn't carry over/i);
  });

  it("an ORDINARY success (no notice) shows NO downgrade banner", async () => {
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
          data: { type: "oauth_complete", platform: "instagram", success: true },
        }),
      );
    });

    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("instagram"),
    );
    expect(screen.queryByTestId("connect-notice")).not.toBeInTheDocument();
  });

  it("an off-allowlist / mangled notice code is ignored gracefully (no banner)", async () => {
    installFetch();
    const props = { ...baseProps(), initialNotice: "totally_bogus_code" };
    render(<JoinStepConnect {...props} />);
    // Let mount settle.
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());
    expect(screen.queryByTestId("connect-notice")).not.toBeInTheDocument();
  });
});

describe("P2-focus — a payload-less focus/nudge must NOT consume the pending connect (fix-round-4)", () => {
  it("focus nudge THEN a popup DENY still surfaces the error banner immediately + clears the spinner (swallowed-denial repro)", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );
    // Connect in flight → spinner up, Continue disabled.
    expect(
      screen.getByRole("button", { name: /^Continue$/i }),
    ).toBeDisabled();

    // The window regains focus while the OAuth popup is still open — a
    // payload-less nudge. It must NOT consume the pending connect.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    // The popup is then DENIED — a terminal failure payload.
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

    // Guard held: the denial is surfaced (not swallowed by a nudge that
    // consumed pendingRef), and the spinner clears immediately — NOT after the
    // ~30s poll cap.
    expect(
      await screen.findByText(/instagram authorization was denied/i),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled(),
    );
    expect(props.onPlatformConnected).not.toHaveBeenCalled();
  });

  it("focus nudge THEN a success payload carrying notice=trial_recycled still renders the notice banner", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    // Bare focus nudge first (must not consume the pending connect)…
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    // …then the terminal success payload that carries the downgrade notice.
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: "oauth_complete",
            platform: "instagram",
            success: true,
            notice: "trial_recycled",
          },
        }),
      );
    });

    const notice = await screen.findByTestId("connect-notice");
    expect(notice).toHaveTextContent(/your free trial doesn't carry over/i);
    // Terminal success still records the platform (independent of the nudge).
    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("instagram"),
    );
  });

  it("a focus nudge ALONE leaves the pending connect intact (spinner stays, no banner, nothing recorded)", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect TikTok/i }),
    );
    expect(
      screen.getByRole("button", { name: /^Continue$/i }),
    ).toBeDisabled();

    // Bare nudge with NO account appearing — the completion poll runs but finds
    // nothing, so the pending connect stays in flight.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    // Give any async handler a beat: pending state must be unchanged.
    await new Promise((r) => setTimeout(r, 20));
    expect(
      screen.getByRole("button", { name: /^Continue$/i }),
    ).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connect-notice")).not.toBeInTheDocument();
    expect(props.onPlatformConnected).not.toHaveBeenCalled();
  });

  it("MULTIPLE consecutive focus nudges still do not consume the pending connect (a later DENY is still surfaced)", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() => expect(props.onPlatformConnected).not.toHaveBeenCalled());

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    // Several bare refocus nudges in a row — idempotent, none may consume.
    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });

    // A terminal DENY after the nudges is still surfaced.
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

    expect(
      await screen.findByText(/instagram authorization was denied/i),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled(),
    );
    expect(props.onPlatformConnected).not.toHaveBeenCalled();
  });
});

describe("R5 — pending lifecycle: no HIDDEN-pending window after a nudge-kicked poll (R4-NEW-1)", () => {
  it("HEADLINE: nudge, poll ends with the popup CLOSED → pending cleared → a later stray cross-tab FAILURE is IGNORED and a stray SUCCESS is NOT recorded", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() =>
      expect(props.onPlatformConnected).not.toHaveBeenCalled(),
    );

    // Connect Instagram → pendingRef true, popup open, spinner up.
    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    // The account is upserted server-side, and the user CLOSES the popup — but
    // NO terminal signal ever arrives (only a bare focus nudge). Baseline was
    // empty, so the nudge-kicked poll detects ig-new on its first attempt and
    // finishes. Because the popup is closed when the poll ends, pendingRef must
    // be cleared (rule 1) — no hidden-pending window remains.
    currentAccounts = [
      { id: "ig-new", platform: "INSTAGRAM", username: "creator" },
    ];
    mockPopup.handle.closed = true;

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("instagram"),
    );

    // Hidden-window probe: a stray cross-tab OAuth FAILURE for an unrelated
    // connect must NOT paint a banner…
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
    // …and a stray SUCCESS payload for a different platform must NOT be recorded
    // (it would attach the WRONG account at Finish).
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "oauth_complete", platform: "tiktok", success: true },
        }),
      );
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(props.onPlatformConnected).not.toHaveBeenCalledWith("tiktok");
  });

  it("legit slow consent: poll ends with the popup STILL OPEN → pending KEPT → a later verified success records + renders the trial_recycled notice", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() =>
      expect(props.onPlatformConnected).not.toHaveBeenCalled(),
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    // Popup stays OPEN (user still on the provider consent screen). An account
    // already exists so the nudge-kicked poll ends promptly, but pendingRef must
    // be KEPT because the popup is still open (rule 1) — the user may be
    // mid-consent, and the close-watcher owns the lifecycle from here.
    currentAccounts = [
      { id: "ig-x", platform: "INSTAGRAM", username: "creator" },
    ];
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("instagram"),
    );

    // A later TERMINAL verified success carrying a downgrade notice is still
    // processed (pendingRef retained → onSignal not short-circuited).
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: "oauth_complete",
            platform: "instagram",
            success: true,
            notice: "trial_recycled",
          },
        }),
      );
    });
    const notice = await screen.findByTestId("connect-notice");
    expect(notice).toHaveTextContent(/your free trial doesn't carry over/i);
  });

  it("legit slow consent: poll ends with the popup STILL OPEN → pending KEPT → a later DENY still surfaces the error banner (no swallowed-denial regression)", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() =>
      expect(props.onPlatformConnected).not.toHaveBeenCalled(),
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Connect TikTok/i }),
    );

    // Popup stays OPEN; account appears so the nudge-kicked poll ends promptly
    // with pending retained (popup open).
    currentAccounts = [
      { id: "tt-x", platform: "TIKTOK", username: "creator" },
    ];
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("tiktok"),
    );

    // A terminal DENY for the still-open attempt is still surfaced — keeping
    // pending when the popup is open must NOT reintroduce the swallowed denial.
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: "oauth_complete",
            platform: "tiktok",
            success: false,
            errorReason: "tiktok_denied",
          },
        }),
      );
    });
    expect(
      await screen.findByText(/tiktok authorization was denied/i),
    ).toBeInTheDocument();
  });

  it("popup closed MID-poll → the watcher defers to the running poll, and the poll finally clears pending (rule 1)", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() =>
      expect(props.onPlatformConnected).not.toHaveBeenCalled(),
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    currentAccounts = [
      { id: "ig-x", platform: "INSTAGRAM", username: "creator" },
    ];
    // Kick the poll (pollingRef becomes true synchronously)…
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    // …then the popup closes WHILE the poll is running: the close-watcher fires
    // but defers to the running poll (pollingRef true → early-return); the
    // poll's finally then observes popup-closed and clears pending.
    act(() => {
      firePopupClose();
    });

    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("instagram"),
    );

    // pending cleared → a later stray success for another platform is ignored.
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "oauth_complete", platform: "tiktok", success: true },
        }),
      );
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(props.onPlatformConnected).not.toHaveBeenCalledWith("tiktok");
  });

  it("popup closed with NO poll running → the close-watcher clears pending immediately (rule 2)", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() =>
      expect(props.onPlatformConnected).not.toHaveBeenCalled(),
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );
    // Spinner up, pending, and no poll running (no nudge fired).
    expect(
      screen.getByRole("button", { name: /^Continue$/i }),
    ).toBeDisabled();

    // User closes the popup with no poll in flight → watcher clears pending +
    // spinner.
    act(() => {
      firePopupClose();
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled(),
    );

    // pending cleared → a later stray failure is ignored (no banner).
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "oauth_signal",
          newValue: JSON.stringify({
            type: "oauth_complete",
            platform: "instagram",
            success: false,
            errorReason: "instagram_denied",
          }),
        }),
      );
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("90s cap with the popup CLOSED clears pending (rule 3) — a later stray signal is ignored", async () => {
    vi.useFakeTimers();
    try {
      installFetch();
      const props = baseProps();
      await act(async () => {
        render(<JoinStepConnect {...props} />);
      });

      act(() => {
        fireEvent.click(
          screen.getByRole("button", { name: /Connect Instagram/i }),
        );
      });
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).toBeDisabled();

      // The popup is closed but neither a signal nor the watcher cleared pending
      // (e.g. an unreadable handle that only later reads closed). The 90s hard
      // cap must clear the pending attempt because the popup is no longer open.
      mockPopup.handle.closed = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(90_000);
      });

      // Spinner cleared…
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled();
      // …and pending cleared → a later stray success is ignored.
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: window.location.origin,
            data: { type: "oauth_complete", platform: "tiktok", success: true },
          }),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(props.onPlatformConnected).not.toHaveBeenCalledWith("tiktok");
    } finally {
      vi.useRealTimers();
    }
  });

  it("90s cap with the popup STILL OPEN retains pending (rule 3) — a later verified success is still recorded", async () => {
    vi.useFakeTimers();
    try {
      installFetch();
      const props = baseProps();
      await act(async () => {
        render(<JoinStepConnect {...props} />);
      });

      act(() => {
        fireEvent.click(
          screen.getByRole("button", { name: /Connect TikTok/i }),
        );
      });

      // Popup stays OPEN across the 90s cap: a genuinely-visible attempt, so the
      // cap must NOT clear pending.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(90_000);
      });

      // A later verified success is still processed (pending retained).
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: window.location.origin,
            data: { type: "oauth_complete", platform: "tiktok", success: true },
          }),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(props.onPlatformConnected).toHaveBeenCalledWith("tiktok");
    } finally {
      vi.useRealTimers();
    }
  });

  it("R5-NEW-1 HEADLINE: 90s cap with a THROWING (COOP-severed) .closed clears pending + spinner (no indefinite stuck state)", async () => {
    vi.useFakeTimers();
    try {
      installFetch();
      const props = baseProps();
      await act(async () => {
        render(<JoinStepConnect {...props} />);
      });

      act(() => {
        fireEvent.click(
          screen.getByRole("button", { name: /Connect Instagram/i }),
        );
      });
      // In-flight: spinner up, Continue disabled.
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).toBeDisabled();

      // The popup handle is COOP-severed: reading `.closed` THROWS and no OAuth
      // signal ever arrives. The conservative isPopupOpen would treat this as
      // "still open" FOREVER (pendingRef + spinner + disabled Continue stuck
      // indefinitely); the 90s cap's STRICT isPopupDefinitelyOpen must fire.
      makePopupClosedThrow();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(90_000);
      });

      // Spinner cleared + Continue re-enabled — the backstop fired…
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled();
      // …and pendingRef cleared → a later stray success for a DIFFERENT platform
      // is ignored (no hidden-pending window a stray signal could hijack).
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: window.location.origin,
            data: { type: "oauth_complete", platform: "tiktok", success: true },
          }),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(props.onPlatformConnected).not.toHaveBeenCalledWith("tiktok");
    } finally {
      vi.useRealTimers();
    }
  });

  it("R5-NEW-1: a THROWING .closed does NOT relax poll-finally conservatism — pending KEPT (isPopupOpen unchanged), later verified success still recorded", async () => {
    installFetch();
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() =>
      expect(props.onPlatformConnected).not.toHaveBeenCalled(),
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Connect Instagram/i }),
    );

    // The handle becomes COOP-severed MID-FLIGHT (`.closed` THROWS). The
    // poll-finally uses the CONSERVATIVE isPopupOpen (throwing → "open"), which
    // the cap-only strict fix must NOT have touched: pendingRef stays HELD after
    // the nudge-kicked poll ends (unlike the popup-CLOSED path which clears it).
    currentAccounts = [
      { id: "ig-x", platform: "INSTAGRAM", username: "creator" },
    ];
    makePopupClosedThrow();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(props.onPlatformConnected).toHaveBeenCalledWith("instagram"),
    );

    // pendingRef retained (throwing handle read as OPEN by the poll-finally) → a
    // later verified success carrying a downgrade notice is still processed.
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: "oauth_complete",
            platform: "instagram",
            success: true,
            notice: "trial_recycled",
          },
        }),
      );
    });
    const notice = await screen.findByTestId("connect-notice");
    expect(notice).toHaveTextContent(/your free trial doesn't carry over/i);
  });
});

describe("R6-NEW-1 — a within-90s second connect cancels the first attempt's stale cap (no cross-attempt clear)", () => {
  it("HEADLINE: attempt 1 (open) → +80s → attempt 2 (COOP-severed handle) → +15s past attempt-1's 90s mark: attempt-2's pending/connecting state SURVIVES", async () => {
    vi.useFakeTimers();
    try {
      installFetch();
      const props = baseProps();
      await act(async () => {
        render(<JoinStepConnect {...props} />);
      });

      // Attempt 1 at t=0 (popup open) → cap1 armed, fires at t=90s.
      act(() => {
        fireEvent.click(
          screen.getByRole("button", { name: /Connect Instagram/i }),
        );
      });
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).toBeDisabled();

      // Advance to t=80s — still inside attempt-1's 90s cap window.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80_000);
      });

      // Attempt 2 at t=80s: a within-90s retry. runConnect MUST cancel attempt
      // 1's cap and arm attempt 2's own (fires t=170s). The SHARED popup handle
      // then becomes COOP-severed (`.closed` THROWS) — the exact case where a
      // STALE attempt-1 cap firing at t=90 would read isPopupDefinitelyOpen()
      // === false and wrongly clear attempt-2's live pending/connecting state.
      act(() => {
        fireEvent.click(
          screen.getByRole("button", { name: /Connect TikTok/i }),
        );
      });
      makePopupClosedThrow();

      // Cross attempt-1's ORIGINAL 90s mark (advance to t=95s). With the fix the
      // stale cap1 was cancelled, so nothing fires here.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });

      // Attempt-2's in-flight state SURVIVED: spinner up, Continue disabled.
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).toBeDisabled();

      // Concrete proof pendingRef survived: a later VERIFIED tiktok success is
      // still recorded (a stale-cap-cleared pendingRef would drop it at
      // onSignal's `if (!pendingRef.current) return` guard → never attached).
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: window.location.origin,
            data: { type: "oauth_complete", platform: "tiktok", success: true },
          }),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(props.onPlatformConnected).toHaveBeenCalledWith("tiktok");
    } finally {
      vi.useRealTimers();
    }
  });

  it("attempt 2's OWN cap fires at its own +90s (cap-eligible closed popup) — once, for attempt 2, and never early at attempt-1's mark", async () => {
    vi.useFakeTimers();
    try {
      installFetch();
      const props = baseProps();
      await act(async () => {
        render(<JoinStepConnect {...props} />);
      });

      // Attempt 1 at t=0.
      act(() => {
        fireEvent.click(
          screen.getByRole("button", { name: /Connect Instagram/i }),
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80_000);
      });

      // Attempt 2 at t=80s; its popup is CLOSED → cap-eligible
      // (isPopupDefinitelyOpen() === false), so attempt-2's own cap will fire.
      act(() => {
        fireEvent.click(
          screen.getByRole("button", { name: /Connect TikTok/i }),
        );
      });
      mockPopup.handle.closed = true;

      // Cross attempt-1's ORIGINAL 90s mark (t=95s): the cancelled cap1 must NOT
      // fire, so attempt 2 is still in flight (Continue disabled).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).toBeDisabled();

      // Reach attempt-2's OWN cap at t=170s (click2 t=80 + 90): it fires once,
      // clearing attempt 2's pending + spinner (popup is closed → cap-eligible).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80_000);
      });
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).not.toBeDisabled();

      // pending cleared by attempt-2's own cap → a later stray success is
      // ignored (the cap fired exactly once and consumed the attempt).
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: window.location.origin,
            data: { type: "oauth_complete", platform: "tiktok", success: true },
          }),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(props.onPlatformConnected).not.toHaveBeenCalledWith("tiktok");
    } finally {
      vi.useRealTimers();
    }
  });

  it("negative variant: a NORMAL definitely-open attempt-2 popup also survives attempt-1's 90s mark (later success records)", async () => {
    vi.useFakeTimers();
    try {
      installFetch();
      const props = baseProps();
      await act(async () => {
        render(<JoinStepConnect {...props} />);
      });

      // Attempt 1 at t=0.
      act(() => {
        fireEvent.click(
          screen.getByRole("button", { name: /Connect Instagram/i }),
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80_000);
      });

      // Attempt 2 at t=80s with a NORMAL, readable, still-OPEN handle
      // (mockPopup.handle.closed stays false — definitely open).
      act(() => {
        fireEvent.click(
          screen.getByRole("button", { name: /Connect TikTok/i }),
        );
      });

      // Cross attempt-1's original 90s mark (t=95s): attempt 2 stays in flight.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(
        screen.getByRole("button", { name: /^Continue$/i }),
      ).toBeDisabled();

      // A later verified tiktok success is recorded — attempt 2 fully survived.
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: window.location.origin,
            data: { type: "oauth_complete", platform: "tiktok", success: true },
          }),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(props.onPlatformConnected).toHaveBeenCalledWith("tiktok");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Connect-completion coherence — a VERIFIED signal resolves a REUSED (re-auth) account id promptly", () => {
  // Mirrors the campaign-creation wizard's StepAccounts contradictory-state
  // repro: the card already reads "Connected" (an account is already
  // linked); the creator clicks "Connect another" but the OAuth flow hands
  // back the SAME account (a re-auth). Pre-fix, the id-diff `done` check
  // never resolves for a reused id, so "Continue" stayed disabled for the
  // full poll budget even though nothing was actually still pending.
  it("re-enables Continue well within one poll interval when postMessage success returns an ALREADY-linked account id", async () => {
    installFetch();
    currentAccounts = [
      { id: "ig-old", platform: "INSTAGRAM", username: "oldcreator" },
    ];
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await waitFor(() =>
      expect(props.onPlatformConnected).not.toHaveBeenCalled(),
    );

    await userEvent.click(
      await screen.findByRole("button", { name: /Connect another Instagram/i }),
    );
    expect(
      screen.getByRole("button", { name: /^Continue$/i }),
    ).toBeDisabled();

    // OAuth genuinely completes but hands back the SAME account — the
    // accounts list never gains a new id.
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "oauth_complete", platform: "instagram", success: true },
        }),
      );
    });

    // Must resolve promptly (well under the full ~15s poll budget) — pre-fix
    // this never resolves via the id-diff alone (the id never changes) until
    // the loop exhausts POLL_MAX_ATTEMPTS.
    await waitFor(
      () =>
        expect(
          screen.getByRole("button", { name: /^Continue$/i }),
        ).not.toBeDisabled(),
      { timeout: 3_000 },
    );
    expect(props.onPlatformConnected).toHaveBeenCalledWith("instagram");
  });
});

describe("D4 — youtube_no_channel shows specific, non-retryable copy (not the generic retry text)", () => {
  it("renders the create-a-channel guidance, not 'try connecting again'", async () => {
    installFetch();
    const props = { ...baseProps(), initialError: "youtube_no_channel" };
    render(<JoinStepConnect {...props} />);
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent(
      /has no YouTube channel\. Create a channel on YouTube first, then reconnect\./i,
    );
    expect(banner).not.toHaveTextContent(/try connecting again/i);
  });
});

/**
 * THE OWNER'S BUG (2026-08): "I tried to add a new campaign and when I got to
 * the connect account section, it loaded accounts from other campaigns for some
 * reason." The screenshot showed FOUR Instagram handles under a green
 * "Connected" chip on a campaign that did not exist yet — three of them already
 * posting for other campaigns, none of them attached to anything here.
 *
 * The list itself is right (a creator has to be able to choose from the
 * accounts they own; scoping it to "already on THIS campaign" would render it
 * empty on the only path that matters). What was wrong was that it CLAIMED
 * attachment and offered no way to choose. These tests pin the replacement: an
 * explicit pick, three distinguishable states, and a payload that says exactly
 * what the commit will do.
 */
describe("step 5 lists the creator's OWN accounts, and never claims they are attached", () => {
  const FOUR_HANDLES: AccountRow[] = [
    { id: "ig-free", platform: "INSTAGRAM", username: "ripple_ugc", campaignId: null },
    {
      id: "ig-other-1",
      platform: "INSTAGRAM",
      username: "easonjiang_official",
      campaignId: "camp-1",
      campaign: { id: "camp-1", name: "Lifting Run" },
    },
    {
      id: "ig-other-2",
      platform: "INSTAGRAM",
      username: "eason.lifts",
      campaignId: "camp-2",
      campaign: { id: "camp-2", name: "Writing Run" },
    },
    {
      id: "ig-other-3",
      platform: "INSTAGRAM",
      username: "writingwitheason",
      campaignId: "camp-3",
      campaign: null,
    },
  ];

  it("only free accounts are listed on a brand-new campaign", async () => {
    installFetch();
    currentAccounts = [...FOUR_HANDLES];
    const props = baseProps();
    render(<JoinStepConnect {...props} />);

    await screen.findByText("@ripple_ugc");
    expect(screen.queryByText("@easonjiang_official")).not.toBeInTheDocument();
    expect(screen.queryByText("@eason.lifts")).not.toBeInTheDocument();
    expect(screen.queryByText("@writingwitheason")).not.toBeInTheDocument();

    // … but nothing is promised. The old card rendered a green "Connected"
    // chip here purely because the list was non-empty.
    expect(screen.queryByText("Attaches on finish")).not.toBeInTheDocument();
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();
    expect(props.onSelectedAccountIdsChange).not.toHaveBeenCalled();
  });

  it("an account posting for another deal is counted instead of rendered as an unusable row", async () => {
    installFetch();
    currentAccounts = [...FOUR_HANDLES];
    render(<JoinStepConnect {...baseProps()} />);

    await screen.findByText("@ripple_ugc");
    expect(screen.getByTestId("accounts-elsewhere-instagram")).toHaveTextContent(
      "3 of your Instagram accounts are posting for other deals.",
    );
    expect(screen.queryByText("@easonjiang_official")).not.toBeInTheDocument();
    expect(screen.queryByText("@eason.lifts")).not.toBeInTheDocument();
    expect(screen.queryByText("@writingwitheason")).not.toBeInTheDocument();

    // The commit refuses to steal an in-use account, so it must not be
    // offerable: only the FREE handle is a checkbox.
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(1);
    expect(checkboxes[0]).toHaveAccessibleName(/ripple_ugc/);
  });

  it("a tracking-only (username) account is never offered: it cannot post", async () => {
    installFetch();
    currentAccounts = [
      { id: "ig-free", platform: "INSTAGRAM", username: "ripple_ugc", campaignId: null, campaign: null },
      { id: "ig-handle", platform: "INSTAGRAM", username: "maya.tracked", campaignId: null, campaign: null, trackingOnly: true },
    ];
    render(<JoinStepConnect {...baseProps()} />);

    await screen.findByText("@ripple_ugc");
    expect(screen.queryByText("@maya.tracked")).not.toBeInTheDocument();
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(1);
    expect(checkboxes[0]).toHaveAccessibleName(/ripple_ugc/);
  });

  it("picking a free account reports its id and flips the card to 'Attaches on finish'", async () => {
    installFetch();
    currentAccounts = [...FOUR_HANDLES];
    const props = baseProps();
    render(<JoinStepConnect {...props} />);

    const row = await screen.findByRole("checkbox", { name: /ripple_ugc/ });
    expect(row).toHaveAttribute("aria-checked", "false");
    await userEvent.click(row);

    expect(row).toHaveAttribute("aria-checked", "true");
    expect(props.onSelectedAccountIdsChange).toHaveBeenLastCalledWith(["ig-free"]);
    // The ROW says what happens to that account; the CARD chip says the
    // platform is covered. Two different strings on purpose — one label for
    // both was exactly what made four listed handles unreadable.
    expect(screen.getByText("Will attach")).toBeInTheDocument();
    expect(screen.getByText("Attaches on finish")).toBeInTheDocument();

    // Clicking again un-picks it — the promise is fully reversible.
    await userEvent.click(row);
    expect(row).toHaveAttribute("aria-checked", "false");
    expect(props.onSelectedAccountIdsChange).toHaveBeenLastCalledWith([]);
  });

  it("multiple accounts per platform: picking a second Instagram retains both", async () => {
    installFetch();
    currentAccounts = [
      { id: "ig-a", platform: "INSTAGRAM", username: "handle_a", campaignId: null },
      { id: "ig-b", platform: "INSTAGRAM", username: "handle_b", campaignId: null },
    ];
    const props = baseProps();
    render(<JoinStepConnect {...props} />);

    await userEvent.click(
      await screen.findByRole("checkbox", { name: /handle_a/ }),
    );
    await userEvent.click(screen.getByRole("checkbox", { name: /handle_b/ }));

    expect(props.onSelectedAccountIdsChange).toHaveBeenLastCalledWith(["ig-a", "ig-b"]);
    expect(screen.getByRole("checkbox", { name: /handle_a/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("picks on DIFFERENT platforms coexist", async () => {
    installFetch();
    currentAccounts = [
      { id: "ig-a", platform: "INSTAGRAM", username: "handle_a", campaignId: null },
      { id: "tt-a", platform: "TIKTOK", username: "handle_t", campaignId: null },
    ];
    const props = baseProps();
    render(<JoinStepConnect {...props} />);

    await userEvent.click(
      await screen.findByRole("checkbox", { name: /handle_a/ }),
    );
    await userEvent.click(screen.getByRole("checkbox", { name: /handle_t/ }));
    expect(props.onSelectedAccountIdsChange).toHaveBeenLastCalledWith([
      "ig-a",
      "tt-a",
    ]);
  });

  it("a restored pick is honoured — and PRUNED when that account is no longer free", async () => {
    installFetch();
    // The account the creator ticked before an OAuth round-trip has since been
    // bound to another campaign. The commit would refuse it, so the UI must
    // stop promising it rather than show a tick the finish will ignore.
    currentAccounts = [
      {
        id: "ig-taken",
        platform: "INSTAGRAM",
        username: "taken",
        campaignId: "camp-9",
        campaign: { id: "camp-9", name: "Somewhere Else" },
      },
    ];
    const props = { ...baseProps(), initialSelectedAccountIds: ["ig-taken"] };
    render(<JoinStepConnect {...props} />);

    await screen.findByText(
      "One of your Instagram accounts is posting for another deal.",
    );
    await waitFor(() =>
      expect(props.onSelectedAccountIdsChange).toHaveBeenCalledWith([]),
    );
    expect(screen.queryByText("Attaches on finish")).not.toBeInTheDocument();
  });

  it("all accounts on a platform in use elsewhere render as one count line", async () => {
    installFetch();
    currentAccounts = [
      {
        id: "tt-taken",
        platform: "TIKTOK",
        username: "taken_tt",
        campaignId: "camp-9",
        campaign: { id: "camp-9", name: "Somewhere Else" },
      },
    ];
    render(<JoinStepConnect {...baseProps()} />);
    expect(
      await screen.findByText(
        "One of your TikTok accounts is posting for another deal.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("@taken_tt")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("five bound accounts render as one count line, not five unusable rows", async () => {
    installFetch();
    currentAccounts = [
      { id: "ig-1", platform: "INSTAGRAM", username: "max_voice_cursor", campaignId: "c1", campaign: { id: "c1", name: "Voice Cursor" } },
      { id: "ig-2", platform: "INSTAGRAM", username: "max_motion", campaignId: "c2", campaign: { id: "c2", name: "Motion" } },
      { id: "ig-3", platform: "INSTAGRAM", username: "easonjiangabc", campaignId: "c3", campaign: { id: "c3", name: "Meshy Ai" } },
      { id: "ig-4", platform: "INSTAGRAM", username: "seed_onboarding_max", campaignId: "c4", campaign: { id: "c4", name: "seed:onboarding deal" } },
      { id: "ig-5", platform: "INSTAGRAM", username: "eason.trades", campaignId: "c5", campaign: { id: "c5", name: "Nook" } },
    ];
    render(<JoinStepConnect {...baseProps()} />);

    expect(
      await screen.findByTestId("accounts-elsewhere-instagram"),
    ).toHaveTextContent(
      "5 of your Instagram accounts are posting for other deals.",
    );
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    for (const handle of [
      "@max_voice_cursor",
      "@max_motion",
      "@easonjiangabc",
      "@seed_onboarding_max",
      "@eason.trades",
    ]) {
      expect(screen.queryByText(handle)).not.toBeInTheDocument();
    }
  });
});

describe("a connect made HERE auto-picks the account it produced (and only that one)", () => {
  it("ticks the newly-appeared account and reports its id, leaving the rest alone", async () => {
    installFetch();
    currentAccounts = [
      { id: "ig-old", platform: "INSTAGRAM", username: "older", campaignId: null },
    ];
    const props = baseProps();
    render(<JoinStepConnect {...props} />);
    await screen.findByText("@older");

    // Baseline captured at click time = { ig-old }.
    await userEvent.click(
      screen.getByRole("button", { name: /Connect another Instagram/i }),
    );
    // OAuth upserts the new account server-side.
    currentAccounts = [
      { id: "ig-new", platform: "INSTAGRAM", username: "brandnew", campaignId: null },
      ...currentAccounts,
    ];
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "oauth_complete", platform: "instagram", success: true },
        }),
      );
    });

    await waitFor(() =>
      expect(props.onSelectedAccountIdsChange).toHaveBeenCalledWith(["ig-new"]),
    );
    // Connecting an account IS the creator saying "use this one" — but it must
    // not sweep up the accounts they did NOT connect.
    expect(
      await screen.findByRole("checkbox", { name: /older/ }),
    ).toHaveAttribute("aria-checked", "false");
  });

  it("a SAME-TAB return (no id baseline) picks the newest free account on that platform", async () => {
    installFetch();
    currentAccounts = [
      { id: "tt-new", platform: "TIKTOK", username: "newest", campaignId: null },
      {
        id: "tt-bound",
        platform: "TIKTOK",
        username: "bound",
        campaignId: "camp-1",
        campaign: { id: "camp-1", name: "Other" },
      },
    ];
    const props = { ...baseProps(), justConnectedPlatform: "tiktok" as const };
    render(<JoinStepConnect {...props} />);

    await waitFor(() =>
      expect(props.onSelectedAccountIdsChange).toHaveBeenCalledWith(["tt-new"]),
    );
  });
});
