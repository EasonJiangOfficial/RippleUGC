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

  it("shows a collapsed Personal-account disclosure only for Instagram, closed by default", () => {
    setup({ platformLabel: "Instagram" });
    const trigger = screen.getByRole("button", {
      name: "What if it's a Personal account?",
    });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    // Collapsed: the detail copy is not in the DOM at all (not just hidden) —
    // this is what keeps the callout short by default instead of the ~300px
    // always-on block that made the modal unreachable on small phones.
    expect(normalized()).not.toContain("Creator or Business");
    expect(normalized()).not.toContain("tell you to switch");
  });

  it("expands the Personal-account disclosure on click, with a coherent single sequence", () => {
    setup({ platformLabel: "Instagram" });
    const trigger = screen.getByRole("button", {
      name: "What if it's a Personal account?",
    });
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(normalized()).toContain("Creator or Business");
    expect(normalized()).toContain("will tell you to switch");
    expect(normalized()).toContain("3 dots");
    expect(normalized()).toContain("UGC Instagram account");
    // Sequence must be coherent: log into / switch to the right account
    // FIRST, then convert THAT account — not the old "convert the currently
    // logged-in account, then switch accounts" ordering the reviewer flagged
    // as mutually confusing.
    const text = normalized();
    expect(text.indexOf("UGC Instagram account")).toBeLessThan(
      text.indexOf("convert"),
    );
  });

  it("does NOT show the Instagram Personal-account disclosure for TikTok or YouTube", () => {
    const { unmount } = setup({ platformLabel: "TikTok" });
    expect(
      screen.queryByRole("button", {
        name: "What if it's a Personal account?",
      }),
    ).toBeNull();
    unmount();

    setup({ platformLabel: "YouTube" });
    expect(
      screen.queryByRole("button", {
        name: "What if it's a Personal account?",
      }),
    ).toBeNull();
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

  /**
   * RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md).
   *
   * This test used to pin `text-amber-800 dark:text-amber-300` and
   * `text-red-700 dark:text-red-300` — the raw Tailwind literals the callout
   * was built from. Those are exactly what the redesign removes: a hardcoded
   * hue does not flip with the theme tokens, and spec §2 puts state on the
   * semantic trio only. So the assertion is RETARGETED, not dropped, and it
   * is stricter than it was: each emphasis span must still carry its own
   * explicit treatment, the risk phrase must be on the danger TOKEN, and no
   * raw palette hue may survive anywhere in the callout (which the old
   * light/dark-pair form could not check).
   */
  it("puts emphasis on tokens, with no raw palette hue left in the callout", () => {
    setup({ platformLabel: "YouTube" });

    const warm = screen.getByText("warmed-up");
    expect(warm.className).toContain("font-medium");

    const risk = screen.getByText("suspension or ban");
    expect(risk.className).toContain("font-medium");
    // The one colour in the sentence, and it is the semantic token.
    expect(risk.className).toContain("text-[var(--color-danger)]");

    // Nothing in the rendered callout may pin a Tailwind palette hue.
    const html = document.body.innerHTML;
    expect(html).not.toMatch(
      /\b(?:bg|text|border)-(?:amber|red|sky|emerald|violet|rose|indigo)-\d{2,3}\b/,
    );
  });
});
