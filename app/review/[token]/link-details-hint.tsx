"use client";

import { useState } from "react";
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
 * ── WHY POPOVER AND NOT TOOLTIP ────────────────────────────────────────────
 * This shipped as a Radix Tooltip and was INERT ON TOUCH DEVICES. Radix's
 * Tooltip opens on pointer hover and keyboard focus only, and it deliberately
 * SUPPRESSES focus that arrives immediately after a pointer-down (so tooltips
 * don't flash open on click). A phone has no hover, and a tap is exactly that
 * suppressed pointer-then-focus sequence — so tapping the eye did nothing at
 * all, and the expiry date was simply unreachable.
 *
 * That is not an edge case on THIS page: /review/[token] is a public link a
 * brand opens from a message, overwhelmingly on a phone. Radix's own guidance
 * is that Tooltip is not for touch and that Popover is the touch-accessible
 * primitive.
 *
 * Popover is therefore the base — it opens on click/tap on every input type,
 * and brings outside-click dismissal, Escape-to-close, and focus management
 * for free. Hover is then layered back on top for mice, so the owner's
 * requested "hover over it and it tells you" behaviour is preserved on
 * desktop.
 *
 * The hover handlers are gated on `pointerType === "mouse"` ON PURPOSE. Touch
 * browsers emit EMULATED mouse events for a tap (pointerenter → click), so an
 * ungated `onPointerEnter` would open the popover and the trigger's own click
 * would immediately toggle it back shut — leaving the control just as dead as
 * the tooltip was, in a way that is easy to miss on a desktop browser.
 *
 * Lives in its own module rather than inside `page.tsx` so the touch/mouse
 * behaviour can be unit-tested directly; see `__tests__/link-details-hint.test.tsx`.
 */
export function LinkDetailsHint({ text }: { text: string }) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Link details"
          onPointerEnter={(e) => {
            if (e.pointerType === "mouse") setOpen(true);
          }}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setOpen(false);
          }}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-colors hover:text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-400 dark:text-slate-500 dark:hover:text-slate-300"
        >
          <Eye className="h-4 w-4" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        className="w-auto max-w-[260px] px-3 py-2 text-center text-xs"
        // A mouse leaving the trigger closes this, so the content must not
        // steal focus on open or the close would yank focus off the page.
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {text}
      </PopoverContent>
    </Popover>
  );
}
