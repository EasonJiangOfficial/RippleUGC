// @vitest-environment jsdom
/**
 * ConnectWarmupWarningGate — the gate that fires the warmed-up-account warning
 * before EVERY Instagram / TikTok / YouTube connect-initiation.
 *
 * These tests pin the gate's contract (the same contract both /accounts and
 * /campaigns/[id] rely on):
 *
 *   1. Requesting a connect opens the warning modal and does NOT start the
 *      OAuth flow (the raw connect action has not run yet).
 *   2. "I understand — continue" runs the original connect action exactly once,
 *      for the requested platform, and closes the modal.
 *   3. "Cancel" closes the modal and runs nothing.
 *   4. The warning fires on EVERY request — there is no "don't show again"
 *      suppression, so a second request after a confirm re-opens it.
 *
 * Tested via the public surface: the `useConnectWithWarning` hook driving the
 * real `ConnectWarmupWarningModal`, wired exactly as the pages wire them.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";
import {
  useConnectWithWarning,
  connectWarningLabel,
  type GatedConnectPlatform,
} from "@/lib/hooks/useConnectWithWarning";

// Mirror the app Button's impersonation dependency without pulling the banner.
vi.mock("framer-motion", () => {
  const React = require("react");
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: {
      div: React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
        const { initial, animate, exit, transition, ...rest } = props;
        return React.createElement("div", { ...rest, ref });
      }),
    },
  };
});

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

/**
 * Tiny harness that wires the hook to the real modal, exactly like the pages
 * do (`requestConnect` aliased as the button handler, modalProps spread onto
 * the modal). `runConnect` is the spy standing in for the OAuth-popup action.
 */
function Harness({
  runConnect,
}: {
  runConnect: (platform: GatedConnectPlatform) => void;
}) {
  const { requestConnect, modalProps } = useConnectWithWarning(runConnect);
  return (
    <div>
      <button onClick={() => requestConnect("instagram")}>
        Connect Instagram
      </button>
      <button onClick={() => requestConnect("tiktok")}>Connect TikTok</button>
      <button onClick={() => requestConnect("youtube")}>Connect YouTube</button>
      <ConnectWarmupWarningModal {...modalProps} />
    </div>
  );
}

const CONFIRM = "I understand, continue";

describe("connect warmup warning gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does NOT run the connect action until the user confirms — the modal opens first", async () => {
    const runConnect = vi.fn();
    const user = userEvent.setup();
    render(<Harness runConnect={runConnect} />);

    // Modal is closed initially; the action has not run.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(runConnect).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Connect Instagram" }));

    // Warning is now shown — but OAuth has still NOT started.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: CONFIRM })).toBeInTheDocument();
    expect(runConnect).not.toHaveBeenCalled();
  });

  it("runs the connect action once (for the requested platform) on confirm, then closes", async () => {
    const runConnect = vi.fn();
    const user = userEvent.setup();
    render(<Harness runConnect={runConnect} />);

    await user.click(screen.getByRole("button", { name: "Connect TikTok" }));
    await user.click(screen.getByRole("button", { name: CONFIRM }));

    expect(runConnect).toHaveBeenCalledTimes(1);
    expect(runConnect).toHaveBeenCalledWith("tiktok");
    // Modal closed after confirm (wait out the framer-motion exit animation).
    await waitFor(
      () => expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      { timeout: 5000 },
    );
  });

  it("does NOT run the connect action on cancel, and closes the modal", async () => {
    const runConnect = vi.fn();
    const user = userEvent.setup();
    render(<Harness runConnect={runConnect} />);

    await user.click(screen.getByRole("button", { name: "Connect YouTube" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(runConnect).not.toHaveBeenCalled();
    await waitFor(
      () => expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      { timeout: 5000 },
    );
  });

  it("fires EVERY time — a second connect after a confirm re-opens the warning (no suppression)", async () => {
    const runConnect = vi.fn();
    const user = userEvent.setup();
    render(<Harness runConnect={runConnect} />);

    // First connect: confirm it.
    await user.click(screen.getByRole("button", { name: "Connect Instagram" }));
    await user.click(screen.getByRole("button", { name: CONFIRM }));
    expect(runConnect).toHaveBeenCalledTimes(1);
    await waitFor(
      () => expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      { timeout: 5000 },
    );

    // Second connect: the warning MUST show again.
    await user.click(screen.getByRole("button", { name: "Connect TikTok" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(runConnect).toHaveBeenCalledTimes(1); // not run again until confirm

    await user.click(screen.getByRole("button", { name: CONFIRM }));
    expect(runConnect).toHaveBeenCalledTimes(2);
    expect(runConnect).toHaveBeenLastCalledWith("tiktok");
  });

  it("labels the warning with the platform being connected", async () => {
    const user = userEvent.setup();
    render(<Harness runConnect={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Connect YouTube" }));

    const dialog = screen.getByRole("dialog");
    // Copy references the specific platform, not a generic fallback.
    expect(within(dialog).getByText(/YouTube account/i)).toBeInTheDocument();
  });

  it("shows Instagram personal-account switch workarounds only when connecting Instagram (collapsed by default)", async () => {
    const user = userEvent.setup();
    render(<Harness runConnect={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Connect Instagram" }));
    const igDialog = screen.getByRole("dialog");
    // Collapsed by default — this is what keeps the modal short enough to
    // reach on small phones instead of the always-on ~300px block.
    const disclosureTrigger = within(igDialog).getByRole("button", {
      name: "What if it's a Personal account?",
    });
    expect(disclosureTrigger).toHaveAttribute("aria-expanded", "false");

    await user.click(disclosureTrigger);
    expect(
      within(igDialog).getByText(/will tell you to/i),
    ).toBeInTheDocument();
    expect(within(igDialog).getByText(/3 dots/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(
      () => expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      { timeout: 5000 },
    );

    await user.click(screen.getByRole("button", { name: "Connect TikTok" }));
    const ttDialog = screen.getByRole("dialog");
    expect(
      within(ttDialog).queryByRole("button", {
        name: "What if it's a Personal account?",
      }),
    ).not.toBeInTheDocument();
  });
});

describe("connectWarningLabel", () => {
  it("maps each gated platform to its display label", () => {
    expect(connectWarningLabel("instagram")).toBe("Instagram");
    expect(connectWarningLabel("tiktok")).toBe("TikTok");
    expect(connectWarningLabel("youtube")).toBe("YouTube");
  });

  it("falls back to a generic label when no platform is pending", () => {
    expect(connectWarningLabel(null)).toBe("account");
  });
});
