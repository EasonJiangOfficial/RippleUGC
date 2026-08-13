/**
 * Shared anchor-a-floating-panel-to-a-trigger placement math for
 * `position: fixed` popovers (StatusPicker's phase menu, DateTimePicker's
 * calendar). One helper so a bug fixed here can't regress in one popover
 * while staying fixed in the other, and so a third popover inherits the
 * correct behaviour instead of copy-pasting a new placement bug.
 *
 * The invariant this exists to guarantee: the panel never overlaps its own
 * trigger. Below is always preferred; flipping above only happens when
 * below genuinely doesn't fit AND above does. If neither fits, we still go
 * below and let the panel run past the viewport edge — a panel that's
 * partly off-screen is recoverable (scroll), a panel painted over its own
 * trigger is not (that's the bug being fixed here).
 */

export interface TriggerRect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
}

export interface PanelSize {
  readonly width: number;
  readonly height: number;
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

export interface PopoverPosition {
  readonly top: number;
  readonly left: number;
}

const DEFAULT_GUTTER = 8;
const DEFAULT_GAP = 4;

export function computePopoverPlacement(
  triggerRect: TriggerRect,
  panel: PanelSize,
  viewport: Viewport,
  opts: { readonly gutter?: number; readonly gap?: number } = {},
): PopoverPosition {
  const gutter = opts.gutter ?? DEFAULT_GUTTER;
  const gap = opts.gap ?? DEFAULT_GAP;

  const spaceBelow = viewport.height - triggerRect.bottom - gap;
  const spaceAbove = triggerRect.top - gap;
  const fitsBelow = spaceBelow >= panel.height;
  const fitsAbove = spaceAbove >= panel.height;

  // Below: top is strictly triggerRect.bottom + gap, so the panel can never
  // start above the trigger's bottom edge — no overlap is possible here by
  // construction, regardless of how the panel clamps against the viewport.
  //
  // Above (only when below doesn't fit and above does): top ends at
  // triggerRect.top - gap - panel.height, i.e. panel.bottom = triggerRect.top
  // - gap < triggerRect.top — no overlap here either. `fitsAbove` guarantees
  // this doesn't go negative, so no gutter clamp is needed (a clamp toward
  // the viewport edge here would push the panel back down INTO the trigger).
  const top = !fitsBelow && fitsAbove
    ? triggerRect.top - gap - panel.height
    : triggerRect.bottom + gap;

  let left = triggerRect.left;
  if (left + panel.width + gutter > viewport.width) {
    left = viewport.width - panel.width - gutter;
  }
  left = Math.max(gutter, left);

  return { top, left };
}
