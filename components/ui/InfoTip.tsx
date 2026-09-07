"use client";

/**
 * InfoTip — the `i` that holds a sentence the screen no longer prints.
 *
 * ⛳ OWNER, 2026-08-31, on the boosted fulfilment panel: *"this is too much
 * text, redesign this to express it in i icons or ui somewhere or simplify it
 * into a few words"*, and on the deactivate row: *"move this subtext into an i
 * icon next to it or something instead of having this big paragraph out"*.
 *
 * ⚠️ A BARE ICON WITH A `title` IS NOT THIS. `title` is dead on touch, dead to
 * most screen readers, and unreachable by keyboard. The trigger here is a real
 * `<button>` inside Radix's `TooltipTrigger`, so it opens on FOCUS as well as
 * hover — the same recipe app/finances/page.tsx uses for "What a projection
 * is". This file exists so that recipe stops being copy-pasted a fourth time.
 *
 * ⚠️ IT ALSO OPENS ON TAP, which the bare Radix tooltip does not. Radix closes
 * on `pointerdown` by design (a tooltip is a hover affordance), so on a phone
 * the content would never appear. Holding `open` here and toggling it on click
 * puts the tap AFTER that close, so the net effect of a tap is "open". That is
 * the whole reason this is controlled rather than a three-line inline usage.
 *
 * `label` is the button's accessible name and must stay SHORT ("About
 * boosting"); the sentence itself lives in `children`, announced when the
 * tooltip opens. Do not duplicate the sentence into the label.
 */

import { useState, type ReactNode } from "react";
import { Info } from "lucide-react";

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/shadcn/tooltip";

export function InfoTip({
  label,
  children,
  testId,
  side = "top",
  className,
}: {
  /** Short accessible name for the trigger, e.g. "About boosting". */
  readonly label: string;
  readonly children: ReactNode;
  /** Applied to the CONTENT; the trigger gets `${testId}-trigger`. */
  readonly testId?: string;
  readonly side?: "top" | "right" | "bottom" | "left";
  readonly className?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={label}
            data-testid={testId ? `${testId}-trigger` : undefined}
            onClick={() => setOpen((o) => !o)}
            className={`inline-flex shrink-0 items-center justify-center rounded-sm text-themed-dim transition-colors duration-state ease-state hover:text-themed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)] ${className ?? ""}`}
          >
            <Info className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side={side} data-testid={testId} className="max-w-xs">
          {children}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
