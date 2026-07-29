// @vitest-environment jsdom
/**
 * Component tests for ConnectWarmupWarningModal — the warmed-up-account
 * warning shown before every social connect.
 *
 * Pins the fixed lede sentence (the platform name must read naturally:
 * "...inactive YouTube account to autoposting...", never "...inactive your
 * YouTube to autoposting..."), the comma button label ("I understand,
 * continue"), and that no em/en dashes remain in the rendered copy.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";

// framer-motion → passthrough so the real modal renders. Components are
// cached per tag so re-renders don't remount the subtree.
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

function normalized(): string {
  return (document.body.textContent ?? "").replace(/\s+/g, " ");
}

function setup(
  over: Partial<Parameters<typeof ConnectWarmupWarningModal>[0]> = {},
) {
  return render(
    <ConnectWarmupWarningModal
      isOpen
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
      {...over}
    />,
  );
}

describe("ConnectWarmupWarningModal", () => {
  it("renders nothing when closed", () => {
    setup({ isOpen: false });
    expect(screen.queryByText("Connect a warmed-up account")).toBeNull();
  });

  it("reads naturally for YouTube", () => {
    setup({ platformLabel: "YouTube" });
    expect(normalized()).toContain(
      "Connecting a brand-new or inactive YouTube account to autoposting risks a platform suspension or ban.",
    );
  });

  it("reads naturally for Instagram", () => {
    setup({ platformLabel: "Instagram" });
    expect(normalized()).toContain(
      "Connecting a brand-new or inactive Instagram account to autoposting risks a platform suspension or ban.",
    );
  });

  it("shows Instagram personal-account switch workarounds only for Instagram", () => {
    setup({ platformLabel: "Instagram" });
    expect(normalized()).toContain("Creator or Business");
    expect(normalized()).toContain("tell you to switch");
    expect(normalized()).toContain("3 dots");
    expect(normalized()).toContain("UGC Instagram account");
  });

  it("does NOT show Instagram personal-account copy for TikTok or YouTube", () => {
    const { unmount } = setup({ platformLabel: "TikTok" });
    expect(normalized()).not.toContain("tell you to switch");
    expect(normalized()).not.toContain("3 dots");
    unmount();

    setup({ platformLabel: "YouTube" });
    expect(normalized()).not.toContain("tell you to switch");
    expect(normalized()).not.toContain("Creator or Business");
  });

  it("falls back to a generic account label", () => {
    setup();
    expect(normalized()).toContain(
      "Connecting a brand-new or inactive account to autoposting risks a platform suspension or ban.",
    );
  });

  it("shows the comma button label and wires confirm/cancel", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    setup({ platformLabel: "TikTok", onConfirm, onCancel });

    const confirm = screen.getByRole("button", {
      name: "I understand, continue",
    });
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("contains no em or en dashes anywhere in the rendered copy", () => {
    setup({ platformLabel: "YouTube" });
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/[–—]/);
  });

  it("uses theme-adaptive emphasis colors readable on the amber callout", () => {
    setup({ platformLabel: "YouTube" });
    const warm = screen.getByText("warmed-up");
    expect(warm.className).toContain("text-amber-800");
    expect(warm.className).toContain("dark:text-amber-300");
    const risk = screen.getByText("suspension or ban");
    expect(risk.className).toContain("text-red-700");
    expect(risk.className).toContain("dark:text-red-300");
  });
});
