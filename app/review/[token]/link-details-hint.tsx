"use client";

import { useRef, useState } from "react";
import { Eye } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/shadcn/popover";

/**
 * The link-details hint — replaces the old permanent footer sentence
 * ("Anyone with this link can respond. It expires Aug 8, 2026.") with a
 * subtle eye icon that reveals the same information on demand.
 *
 * Three separate defects shaped this component. All three are easy to
 * reintroduce, so each rule below is load-bearing.
 *
 * ── 1. WHY POPOVER AND NOT TOOLTIP (inert on touch) ────────────────────────
 * This first shipped as a Radix Tooltip and did NOTHING on a phone. Tooltip
 * opens on pointer hover and keyboard focus only, and it deliberately
 * suppresses focus arriving right after a pointer-down (so tooltips don't
 * flash open on click). A touch device has no hover, and a tap IS that
 * suppressed pointer-then-focus sequence. The expiry date was unreachable —
 * and the tooltip was not openable with Enter either, since it reacts to
 * focus rather than activation.
 *
 * That is not an edge case here: /review/[token] is a public link a brand
 * opens from a message, overwhelmingly on a phone. Popover opens on tap for
 * every input type and brings outside-dismiss, Escape, and focus management
 * with it.
 *
 * ── 2. WHY HOVER MUST NOT MOVE FOCUS (focus theft) ─────────────────────────
 * Radix Popover moves focus into the content on open and restores it to the
 * trigger on close. That is correct for a deliberate open (tap / Enter) and
 * WRONG for hover: this page has a feedback textarea inches away, so a mouse
 * merely PASSING OVER the icon while someone typed would open, then close,
 * then yank the caret out of their sentence and onto the eye button.
 *
 * So the auto-focus events are suppressed only when the current open came
 * from hover (`openedByHover`). Keyboard and touch keep Radix's real focus
 * management — focus enters the content and returns to the trigger — because
 * for those inputs the open was intentional and focus is how the content is
 * reached at all.
 *
 * ── 3. WHY A MOUSE CLICK MUST NOT TOGGLE (click closed it) ─────────────────
 * With hover-to-open, the popover is already open by the time a mouse user
 * clicks — and clicking an info icon is the obvious thing to do. Radix's
 * trigger toggles on click, so that click CLOSED the hint, and it could not
 * be reopened without moving the pointer away and back.
 *
 * For a mouse, hover alone governs the control, so the trigger's toggle is
 * suppressed. `preventDefault()` is what suppresses it: Radix composes the
 * trigger's own handler with `checkForDefaultPrevented`, so a prevented
 * click never reaches its toggle. Touch and keyboard activations still
 * toggle normally — `detail === 0` identifies a keyboard-activated click,
 * which carries no preceding pointer event.
 */
export function LinkDetailsHint({ text }: { text: string }) {
  const [open, setOpen] = useState(false);

  /**
   * True while the CURRENT open was initiated by mouse hover. Read inside the
   * auto-focus handlers, and deliberately left set until the close event has
   * been handled — clearing it any earlier would let the close restore focus.
   */
  const openedByHover = useRef(false);

  /** Which input produced the most recent pointer interaction with the trigger. */
  const lastPointerType = useRef<string | null>(null);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        // Radix reaches here for tap / keyboard / outside-dismiss / Escape —
        // never for our hover, which calls setOpen directly. So an open that
        // arrives through this path is a deliberate one.
        if (next) openedByHover.current = false;
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Link details"
          onPointerDown={(e) => {
            lastPointerType.current = e.pointerType;
          }}
          onPointerEnter={(e) => {
            // Gated on "mouse" because touch browsers emit EMULATED mouse
            // events for a tap (pointerenter -> click); ungated, this would
            // open the popover and let the tap's own click toggle it straight
            // back shut — dead again, and invisible on a desktop browser.
            if (e.pointerType !== "mouse") return;
            lastPointerType.current = "mouse";

            // MIXED INPUT: only claim `openedByHover` when this hover is what
            // actually OPENS the popover. Claiming it while already open
            // stranded focus on document.body — a keyboard/tap open puts focus
            // INSIDE the content, so if a stray mouse then wandered across the
            // icon and away, the close suppressed focus restoration and the
            // content unmounted out from under the focused element with
            // nowhere to send focus back to.
            if (open) return;

            openedByHover.current = true;
            setOpen(true);
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== "mouse") return;
            setOpen(false);
          }}
          onClick={(e) => {
            const keyboardActivated = e.detail === 0;
            if (!keyboardActivated && lastPointerType.current === "mouse") {
              e.preventDefault();
            }
          }}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-themed-muted transition-colors hover:text-themed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] dark:text-themed-dim dark:hover:text-themed-muted"
        >
          <Eye className="h-4 w-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        className="w-auto max-w-[260px] px-3 py-2 text-center text-xs"
        onOpenAutoFocus={(e) => {
          if (openedByHover.current) e.preventDefault();
        }}
        onCloseAutoFocus={(e) => {
          if (openedByHover.current) {
            e.preventDefault();
            openedByHover.current = false;
          }
        }}
      >
        {text}
      </PopoverContent>
    </Popover>
  );
}
