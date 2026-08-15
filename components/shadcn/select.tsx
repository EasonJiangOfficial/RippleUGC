"use client"

import * as React from "react"
import * as SelectPrimitive from "@radix-ui/react-select"
import { Check, ChevronDown, ChevronUp } from "lucide-react"

import { cn } from "@/lib/utils"

const Select = SelectPrimitive.Root

const SelectGroup = SelectPrimitive.Group

const SelectValue = SelectPrimitive.Value

const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Trigger
    ref={ref}
    className={cn(
      "flex h-9 w-full items-center justify-between whitespace-nowrap rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm ring-offset-background data-[placeholder]:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50 [&>span]:line-clamp-1",
      className
    )}
    {...props}
  >
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDown className="h-4 w-4 opacity-50" />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
))
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName

const SelectScrollUpButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollUpButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollUpButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollUpButton
    ref={ref}
    className={cn(
      "flex cursor-default items-center justify-center py-1",
      className
    )}
    {...props}
  >
    <ChevronUp className="h-4 w-4" />
  </SelectPrimitive.ScrollUpButton>
))
SelectScrollUpButton.displayName = SelectPrimitive.ScrollUpButton.displayName

const SelectScrollDownButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollDownButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollDownButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollDownButton
    ref={ref}
    className={cn(
      "flex cursor-default items-center justify-center py-1",
      className
    )}
    {...props}
  >
    <ChevronDown className="h-4 w-4" />
  </SelectPrimitive.ScrollDownButton>
))
SelectScrollDownButton.displayName =
  SelectPrimitive.ScrollDownButton.displayName

/**
 * Stacking layer for the PORTALLED menu — deliberately NOT shadcn's stock
 * `z-50`.
 *
 * `SelectPrimitive.Portal` mounts the menu on `document.body`, where it is a
 * `position: fixed` SIBLING of every other portalled overlay in this app — and
 * this app's overlays live far above 50: `SlideoutPanel` panels are `z-[101]`
 * / `z-[111]` (`SLIDEOUT_LAYER_BASE` / `_ELEVATED`) and `Modal` roots are
 * `z-50` / `z-[120]` (`MODAL_LAYER_BASE` / `_ELEVATED`). At `z-50` a Select
 * opened inside a slide-out paints BEHIND the opaque panel: it is genuinely
 * open, hit-testable and keyboard-usable, but invisible — so the user clicks
 * the trigger and "nothing happens". That is the planner's UGC Deal picker
 * (2026-08-10); jsdom cannot see it because jsdom has no stacking contexts.
 *
 * A popper is always the topmost TRANSIENT layer, so it belongs above every
 * overlay — the same call `components/ui/DateTimePicker.tsx` already makes for
 * its portalled calendar (`z-[9999]`). Kept below the toast container
 * (`z-[9999]`) so toasts still win.
 *
 * Portalling into the panel instead (Radix's `Portal container` prop) is NOT
 * an option here: the panel's body is `overflow-y-auto`, which clips the menu.
 *
 * ⚠️ THIS VALUE REGRESSED ONCE ALREADY (#1297/#1298), after this exact
 * docblock was written: `z-50` came back and the SAME class of bug shipped a
 * second time, with the incident this time attributed to `PlannerSlideout.tsx`
 * (current `main` no longer renders that overlay inline — it delegates to
 * `SlideoutPanel`, whose real z is `z-[101]`/`z-[111]` as above; the `z-50`
 * text still in that file is dead code inside a disabled warmup-recording
 * modal's JSX comment). Same root cause, same fix, twice — which is why there
 * are now TWO independent guards on this one class:
 *
 *   - `components/shadcn/__tests__/select-portal-layer.test.tsx` — renders the
 *     component and reads the LIVE className, proven in a real browser by
 *     `e2e/visual/ugc-deal-dropdown-audit.mjs`.
 *   - `__tests__/select-content-zindex-guard.test.ts` — a static tripwire that
 *     parses this file's SOURCE (comment-stripped, so its own incident prose
 *     above can't fool the scan) and compares the z-index tokens directly.
 *
 * Do not "simplify" this back to one guard; each caught a real regression the
 * other's approach would have missed.
 */
const SELECT_CONTENT_Z = "z-[200]";

const SelectContent = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className, children, position = "popper", ...props }, ref) => (
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      ref={ref}
      className={cn(
        // `max-w-[--radix-popper-available-width]` alongside the existing
        // max-height: without it, a SelectItem's intrinsic content width
        // (e.g. a long campaign name) can grow the popper past the right
        // edge of a narrow (390px) viewport — `min-w-[var(--radix-select-
        // trigger-width)]` on the Viewport below only sets a FLOOR, not a
        // ceiling. Found via the campaign-picker mobile capture: an
        // unclamped long name overflowed the viewport by ~60px.
        SELECT_CONTENT_Z,
        "relative max-h-[--radix-select-content-available-height] max-w-[--radix-popper-available-width] min-w-[8rem] overflow-y-auto overflow-x-hidden rounded-md border bg-popover text-popover-foreground shadow-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 origin-[--radix-select-content-transform-origin]",
        position === "popper" &&
          "data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1",
        className
      )}
      position={position}
      {...props}
    >
      <SelectScrollUpButton />
      <SelectPrimitive.Viewport
        className={cn(
          "p-1",
          position === "popper" &&
            "h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)]"
        )}
      >
        {children}
      </SelectPrimitive.Viewport>
      <SelectScrollDownButton />
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
))
SelectContent.displayName = SelectPrimitive.Content.displayName

const SelectLabel = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Label>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={cn("px-2 py-1.5 text-sm font-semibold", className)}
    {...props}
  />
))
SelectLabel.displayName = SelectPrimitive.Label.displayName

const SelectItem = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item>
>(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Item
    ref={ref}
    className={cn(
      // `[&>span]:min-w-0 [&>span]:flex-1`: Radix's `ItemText` (rendered
      // internally as a bare, unstyled `<span>`) strips out any
      // `className`/`style` prop passed to it — see @radix-ui/react-select's
      // SelectItemText, which destructures and discards both — so a
      // long/truncating `children` node can only be constrained from HERE,
      // the parent's side. It's the only in-flow flex child of this row
      // (the indicator span above is `absolute`, out of flow), so this
      // selector can only ever match it. Without it, ItemText's automatic
      // min-width defaults to its content's min-content — the full width of
      // a nowrap/truncate span inside `children` — so truncation never
      // triggers; a long option instead silently overflows this row (caught
      // by the campaign-picker mobile capture).
      "relative flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-sm outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>span]:min-w-0 [&>span]:flex-1",
      className
    )}
    {...props}
  >
    <span className="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
      <SelectPrimitive.ItemIndicator>
        <Check className="h-4 w-4" />
      </SelectPrimitive.ItemIndicator>
    </span>
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
  </SelectPrimitive.Item>
))
SelectItem.displayName = SelectPrimitive.Item.displayName

const SelectSeparator = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Separator
    ref={ref}
    className={cn("-mx-1 my-1 h-px bg-muted", className)}
    {...props}
  />
))
SelectSeparator.displayName = SelectPrimitive.Separator.displayName

export {
  Select,
  SelectGroup,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectLabel,
  SelectItem,
  SelectSeparator,
  SelectScrollUpButton,
  SelectScrollDownButton,
}
