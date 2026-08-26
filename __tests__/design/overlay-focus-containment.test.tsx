// @vitest-environment jsdom
/**
 * The behavioural half of the interaction guards — the part a source grep
 * cannot honestly prove.
 *
 * Two of these were measured on the live app and both were real:
 *  - Opening the Post Details slideout left focus on the trigger. THIRTY
 *    consecutive Tab presses never entered the panel; they walked the planner
 *    rows behind it.
 *  - The "New Campaign" modal walked all seven campaign cards underneath
 *    before reaching its own Close, and Escape closed it without giving focus
 *    back to the trigger.
 *
 * The first version of these guards asserted on file text, and passed while
 * `aria-modal` had been deleted — the string still sat in a comment two lines
 * up. So they are rendered and driven here instead.
 */
import { describe, it, expect, afterEach } from "vitest";
import React, { useContext, useState } from "react";
import { render, screen, cleanup, act } from "@testing-library/react";
import { MotionConfigContext } from "framer-motion";
import { Modal } from "@/components/ui/Modal";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { MotionProvider } from "@/components/providers/MotionProvider";

afterEach(cleanup);

/** Harness: a real trigger button outside the overlay, so focus RESTORE is testable. */
function Harness({ kind }: { kind: "modal" | "slideout" }) {
  const [open, setOpen] = useState(false);
  const body = (
    <>
      <input aria-label="First field" />
      <button type="button">Save</button>
    </>
  );
  return (
    <>
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
        Open
      </button>
      <button type="button" data-testid="behind">
        Behind
      </button>
      {kind === "modal" ? (
        <Modal isOpen={open} onClose={() => setOpen(false)} title="Overlay">
          {body}
        </Modal>
      ) : (
        <SlideoutPanel open={open} onClose={() => setOpen(false)} title="Overlay">
          {body}
        </SlideoutPanel>
      )}
    </>
  );
}

function tab(shiftKey = false) {
  act(() => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }),
    );
  });
}

for (const kind of ["modal", "slideout"] as const) {
  describe(`${kind}: focus containment`, () => {
    it("declares itself a modal dialog", async () => {
      render(<Harness kind={kind} />);
      await act(async () => {
        screen.getByTestId("trigger").click();
      });
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog).toBeTruthy();
      expect(dialog.getAttribute("aria-modal")).toBe("true");
    });

    it("moves focus INTO the panel on open", async () => {
      render(<Harness kind={kind} />);
      const trigger = screen.getByTestId("trigger");
      trigger.focus();
      await act(async () => {
        trigger.click();
      });
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.contains(document.activeElement)).toBe(true);
    });

    it("Tab never reaches a control behind the backdrop", async () => {
      render(<Harness kind={kind} />);
      const trigger = screen.getByTestId("trigger");
      trigger.focus();
      await act(async () => {
        trigger.click();
      });
      const dialog = document.querySelector('[role="dialog"]')!;
      const behind = screen.getByTestId("behind");
      // The measured failure was 30 presses that never entered the panel.
      // Walk the same 30 and assert the inverse: never leaves it.
      for (let i = 0; i < 30; i++) {
        tab();
        expect(document.activeElement).not.toBe(behind);
        expect(document.activeElement).not.toBe(trigger);
        expect(dialog.contains(document.activeElement)).toBe(true);
      }
    });

    it("Shift+Tab wraps backwards inside the panel too", async () => {
      render(<Harness kind={kind} />);
      const trigger = screen.getByTestId("trigger");
      trigger.focus();
      await act(async () => {
        trigger.click();
      });
      const dialog = document.querySelector('[role="dialog"]')!;
      for (let i = 0; i < 10; i++) {
        tab(true);
        expect(dialog.contains(document.activeElement)).toBe(true);
      }
    });

    it("Escape closes it and hands focus back to the trigger", async () => {
      render(<Harness kind={kind} />);
      const trigger = screen.getByTestId("trigger");
      trigger.focus();
      await act(async () => {
        trigger.click();
      });
      expect(document.activeElement).not.toBe(trigger);
      await act(async () => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
      expect(document.activeElement).toBe(trigger);
    });
  });
}

describe("MotionProvider actually delivers reducedMotion to motion consumers", () => {
  // Not a grep for the string `reducedMotion="user"` — that string also lives
  // in the file's own docblock, which is how the first draft of this guard
  // passed while the prop had been deleted. This reads the context every
  // `motion` component below the provider reads.
  function Probe() {
    const cfg = useContext(MotionConfigContext);
    return <span data-testid="probe">{String(cfg.reducedMotion)}</span>;
  }

  it("puts reducedMotion=user on the motion context", () => {
    render(
      <MotionProvider>
        <Probe />
      </MotionProvider>,
    );
    expect(screen.getByTestId("probe").textContent).toBe("user");
  });

  it("is not the framer default", () => {
    render(<Probe />);
    expect(screen.getByTestId("probe").textContent).not.toBe("user");
  });
});
