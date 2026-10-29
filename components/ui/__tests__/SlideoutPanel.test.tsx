// @vitest-environment jsdom
/**
 * SlideoutPanel — pins two things this round's fix touched:
 *
 * 1. The ref-counted body scroll-lock (module-scope counter + saved
 *    `previousBodyOverflow`, shared across every mounted panel — see the
 *    component's own doc comment for why a naive per-instance lock/unlock is
 *    wrong here). Covers: two panels open/one closes (body must stay
 *    locked), unmount-while-open (must still release), a panel that never
 *    opens (must never acquire), save/restore of a pre-existing external
 *    `overflow` value, and StrictMode's double effect invocation (must not
 *    leave the lock stuck on or stuck off).
 * 2. The dialog accessibility contract: `role="dialog"` + `aria-label`
 *    (from the now-required `title` prop), and the ABSENCE of
 *    `aria-modal` — this component doesn't trap focus, so `aria-modal`
 *    would be a lie (see the component's inline comment above the panel
 *    element).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import React, { useState } from "react";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";

// framer-motion passthrough — cached per tag (same pattern as the
// VideoPreviewSlideout/PopularCreatorCard/TrendingFormatCard test files): an
// uncached Proxy mock returns a new component identity every render, which
// would remount the subtree and reset state under test.
vi.mock("framer-motion", () => {
  const ReactLib = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        ReactLib.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, ...rest } = props;
          return ReactLib.createElement(tag, { ...rest, ref });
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

afterEach(() => {
  cleanup();
  // The scroll-lock counter is module-scope (by design — see the component's
  // doc comment) and outlives any one test's unmount if a test forgets to
  // close/unmount everything it opened. Reset the body's inline style so a
  // leak in one test can't masquerade as a pass in the next; each test below
  // independently asserts its own lock/unlock transitions before this runs.
  document.body.style.overflow = "";
});

describe("SlideoutPanel — dialog accessibility contract", () => {
  // This assertion used to read `not.toHaveAttribute("aria-modal")`, and that
  // was the RIGHT call at the time: `aria-modal` tells assistive tech that
  // nothing outside the node exists, and this panel left focus parked on the
  // trigger — 30 consecutive Tab presses walked the page behind the backdrop
  // instead of entering the panel. The promise would have been a lie.
  //
  // lib/use-focus-trap.ts now supplies the missing half (focus moves in, Tab
  // is contained, Escape restores focus to the trigger), so the attribute is
  // honest and the assertion flips. Behaviour is pinned in
  // __tests__/design/overlay-focus-containment.test.tsx — do NOT re-add
  // `aria-modal` here without that.
  it("exposes role=dialog with an aria-label from the required title, and a truthful aria-modal", async () => {
    render(
      <SlideoutPanel open onClose={() => {}} title="My Panel">
        content
      </SlideoutPanel>,
    );
    const dialog = await screen.findByRole("dialog", { name: "My Panel" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
  });

  it("gives the close (X) button an accessible name", async () => {
    render(
      <SlideoutPanel open onClose={() => {}} title="My Panel">
        content
      </SlideoutPanel>,
    );
    expect(await screen.findByRole("button", { name: "Close" })).toBeInTheDocument();
  });
});

describe("SlideoutPanel — ref-counted body scroll lock", () => {
  it("locks body overflow when a single panel opens", async () => {
    render(
      <SlideoutPanel open onClose={() => {}} title="A">
        a
      </SlideoutPanel>,
    );
    await screen.findByRole("dialog", { name: "A" });
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("never acquires the lock for a panel that never opens", () => {
    render(
      <SlideoutPanel open={false} onClose={() => {}} title="A">
        a
      </SlideoutPanel>,
    );
    expect(screen.queryByRole("dialog", { name: "A" })).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("");
  });

  it("keeps the body locked while ONE of TWO simultaneously-open panels closes, and only unlocks when the last one closes", async () => {
    function Harness() {
      const [aOpen, setAOpen] = useState(true);
      const [bOpen, setBOpen] = useState(true);
      return (
        <>
          <SlideoutPanel open={aOpen} onClose={() => {}} title="A">
            a
          </SlideoutPanel>
          <SlideoutPanel open={bOpen} onClose={() => {}} title="B">
            b
          </SlideoutPanel>
          <button onClick={() => setAOpen(false)}>close-a</button>
          <button onClick={() => setBOpen(false)}>close-b</button>
        </>
      );
    }
    render(<Harness />);
    await screen.findByRole("dialog", { name: "A" });
    await screen.findByRole("dialog", { name: "B" });
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.click(screen.getByText("close-a"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "A" })).not.toBeInTheDocument(),
    );
    // B is still open — the shared lock must NOT release yet.
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.click(screen.getByText("close-b"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "B" })).not.toBeInTheDocument(),
    );
    expect(document.body.style.overflow).toBe("");
  });

  it("saves and restores a pre-existing external overflow value instead of clobbering it to empty string", async () => {
    // Simulate some OTHER piece of UI (or an inline style) having already
    // set a non-default overflow before this panel ever opened.
    document.body.style.overflow = "scroll";
    const { rerender } = render(
      <SlideoutPanel open onClose={() => {}} title="A">
        a
      </SlideoutPanel>,
    );
    await screen.findByRole("dialog", { name: "A" });
    expect(document.body.style.overflow).toBe("hidden");

    rerender(
      <SlideoutPanel open={false} onClose={() => {}} title="A">
        a
      </SlideoutPanel>,
    );
    await waitFor(() => expect(document.body.style.overflow).toBe("scroll"));
  });

  it("releases the lock when the panel unmounts while still open (no explicit close first)", async () => {
    const { unmount } = render(
      <SlideoutPanel open onClose={() => {}} title="A">
        a
      </SlideoutPanel>,
    );
    await screen.findByRole("dialog", { name: "A" });
    expect(document.body.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("");
  });

  it("is safe under StrictMode's double-invocation of effects — still exactly balanced (locked once while open, released once on unmount)", async () => {
    const { unmount } = render(
      <React.StrictMode>
        <SlideoutPanel open onClose={() => {}} title="A">
          a
        </SlideoutPanel>
      </React.StrictMode>,
    );
    await screen.findByRole("dialog", { name: "A" });
    expect(document.body.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("");
  });
});

describe("SlideoutPanel Escape vs an open select", () => {
  it("an Escape inside an open SelectField closes only the menu; the next Escape closes the panel", async () => {
    const { SelectField } = await import("@/components/ui/SelectField");
    await import("@/__tests__/helpers/select-field");
    const onClose = vi.fn();
    render(
      <SlideoutPanel open onClose={onClose} title="Post">
        <SelectField
          aria-label="Privacy"
          value="a"
          onValueChange={() => {}}
          options={[
            { value: "a", label: "Public" },
            { value: "b", label: "Only me" },
          ]}
        />
      </SlideoutPanel>,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Privacy" }));
    const listbox = await screen.findByRole("listbox");
    fireEvent.keyDown(listbox, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole("combobox", { name: "Privacy" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
