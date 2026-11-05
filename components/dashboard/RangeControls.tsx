"use client";

import { DateField } from "@/components/ui/DateField";

/**
 * Shared segmented pill tabs + the two-date custom range picker, EXTRACTED
 * from app/brand/dashboard/BrandTopVideosSection.tsx (its RangeTabs / SortTabs
 * markup and CustomRangePicker) so the creator dashboard's PAGE-LEVEL
 * analytics range selector renders the exact same UI instead of duplicating
 * the markup.
 *
 * Extraction is behavior-preserving for the existing card callers:
 *   - `SegmentedTabs` without `disableButtons` renders the old RangeTabs DOM
 *     byte-for-byte (container-level `pointer-events-none` disable only);
 *   - `SegmentedTabs` with `disableButtons` renders the old SortTabs DOM
 *     (buttons additionally carry the `disabled` attribute);
 *   - `CustomRangePicker` moved verbatim (same aria-labels, classes, min/max
 *     cross-constraints).
 *
 * V2.1 restyle (unit 3.1): the segmented control now borrows `ui/Tabs`'
 * exported `tabClass("segmented", …)` and its `--border-strong` frame rather
 * than growing a third look. The primitive itself is NOT swapped in: `Tabs`
 * hardcodes `role="tablist"`/`aria-selected`, and these are `role="group"`
 * + `aria-pressed` toggle groups asserted as such by the creator dashboard
 * and both leader dashboards. Inputs move onto `.glass-input`, the canonical
 * flat field, and their labels onto the spec's micro-caps eyebrow (Inter).
 */

import { useId } from "react";
import { tabClass } from "@/components/ui/Tabs";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

export interface SegmentedTabOption<T extends string> {
  value: T;
  label: string;
  /**
   * ⛳ THIS SEGMENT IS THE PREMIUM RAIL, so when it is the SELECTED one it
   * wears the product's boosted colour instead of the neutral fill. Only
   * meaningful together with `emphasis` (see that prop). Blue means BOOSTED
   * everywhere else on the deal page (the BOOSTED chip, the Klein left edge on
   * the partner-run cards), so painting the "Normal posting" segment blue when
   * IT is selected would spend the one colour the page reserves for one thing.
   */
  accent?: boolean;
}

export interface SegmentedTabsProps<T extends string> {
  options: ReadonlyArray<SegmentedTabOption<T>>;
  value: T;
  onChange: (next: T) => void;
  /** Accessible group name (e.g. "Top videos range", "Analytics range"). */
  ariaLabel: string;
  disabled?: boolean;
  /**
   * Also set the `disabled` attribute on each button (the SortTabs variant);
   * the default matches RangeTabs (container-level pointer-events disable).
   */
  disableButtons?: boolean;
  /**
   * Equal-width segments filling the container, instead of shrink-to-label.
   *
   * `justify-between` on labels of different widths sets each gap from the
   * LABEL lengths, so no two gaps match and changing the selection reflows the
   * row (owner 2026-08-24: *"this is weird spacing"* on the Earnings tile).
   * `flex-1 basis-0` makes every segment the same width, which makes every gap
   * the `gap-*` value and nothing else.
   */
  fill?: boolean;
  /** `"xs"` is the compact stat-tile geometry — see the Earnings tile. */
  size?: "default" | "xs";
  /**
   * ⛳ THE RAIL SWITCH IS NOT A FILTER STRIP (owner, 2026-09-01: *"make these
   * toggles more noticible theyre too small and have no color or
   * differentiation"*).
   *
   * The default geometry is a 12px quiet strip whose selected cell is white on
   * near-white with a hairline shadow — correct for a dashboard range filter
   * that must not out-shout its own chart, and far too quiet for the control
   * that decides which RAIL a UGC Deal posts on. `emphasis` gives that control
   * a real target (44px, the shell's mobile minimum), body-sm labels, a framed
   * track, and a SELECTED cell that is filled rather than merely lighter.
   *
   * ⛔ IT IS STILL A SEGMENTED CONTROL, NOT A SWITCH. Owner, 2026-08-31:
   * *"It should not be like a switch toggle. It should just be like both of
   * them are there and then you switch between them"*. Both labels stay on
   * screen and the unselected one keeps full-strength text (`text-themed`, not
   * `text-themed-muted`) so it reads as the other choice rather than as a
   * disabled one.
   */
  emphasis?: boolean;
  /** Extra classes on the group container (spacing only). */
  className?: string;
  /**
   * Render a real RADIO GROUP instead of the default `role="group"` of
   * `aria-pressed` toggle buttons.
   *
   * ⛳ WHY THIS EXISTS (2026-08-31). The default shape is a set of independent
   * toggles, which is honest for a FILTER strip but wrong for a control that
   * picks one of N mutually exclusive things: a screen reader announces
   * "pressed", not "selected 1 of 2", and there is no arrow-key movement
   * between the cells. `PostRailChoice` picks the rail a post goes out on, so
   * it takes this mode.
   *
   * It is a NATIVE `<input type="radio">` per cell (visually hidden inside its
   * label), so roving tab order, arrow keys, Home/End and the selected-state
   * announcement all come from the browser rather than from a hand-rolled
   * keydown handler. The existing callers are untouched: the default is still
   * the button/`aria-pressed` group their tests assert.
   */
  radio?: boolean;
  /** With `radio`, each cell's input gets `data-testid={`${testIdPrefix}-${value}`}`. */
  testIdPrefix?: string;
}

/** Segmented pill control, styled like the Top-videos range tabs. */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  disabled,
  disableButtons = false,
  fill = false,
  size = "default",
  emphasis = false,
  className = "",
  radio = false,
  testIdPrefix,
}: SegmentedTabsProps<T>) {
  const xs = size === "xs";
  // One radio NAME per mounted control, so two segmented controls on one page
  // (the planner slide-out and the composer both mount a rail picker) are two
  // independent groups instead of one group of four.
  const groupName = useId();
  const container = [
    "flex items-center surface-secondary transition-opacity",
    emphasis ? "p-1" : "p-0.5",
    fill ? "w-full gap-0.5" : "flex-wrap gap-1",
    xs ? "rounded-md border border-themed" : "rounded-lg",
    // A framed track, so the control reads as one object at a glance instead
    // of two words floating on the page ground.
    emphasis ? "border border-themed" : "",
    disabled ? "pointer-events-none opacity-60" : "",
    className,
  ].join(" ");
  const segment = [
    "font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
    // Equal widths, and `min-w-0`/`truncate` so a long label shrinks its own
    // segment instead of stealing width from its neighbours.
    fill ? "flex-1 basis-0 min-w-0 truncate text-center" : "",
    // ⛳ `text-control`, NOT `text-[10px]`. The merge put back an off-scale raw
    // size here. This is a segmented CONTROL, and the V2.2 control-scale rule
    // is that every control takes the `control` step (12px, one below
    // `body-sm`) — the same step `tabClass("segmented")` above already emits
    // and the same one `ui/Button` asserts for every size. 10px is the
    // micro-caps treatment reserved for quiet, non-interactive labels, so a
    // raw size here made the toggle a fourth type scale of its own. The
    // COMPACT GEOMETRY is what protects the stat tile's truncation room, and
    // that is unchanged.
    xs
      ? "rounded-sm px-1.5 py-0.5 text-control"
      : emphasis
        // `min-h-11` is 44px, the shell's mobile touch target, and the same
        // height at 1440 — the owner's complaint was that it is too small to
        // notice, which is true on a desktop too.
        ? "rounded-md px-4 min-h-11 text-body-sm"
        : "rounded-md px-2.5 py-1 text-xs",
  ].join(" ");
  const active = emphasis
    ? "bg-[var(--surface)] text-themed border border-[var(--border-strong)] shadow-sm"
    : "bg-[var(--surface)] text-themed shadow-sm";
  /**
   * ⛳ THE SELECTED PREMIUM SEGMENT IS KLEIN-FILLED. `--color-primary`
   * (#0a66ed) on `--color-primary-foreground` (#ffffff) is 5.08:1 — the ratio
   * app/globals.css already writes out for this exact pair — in BOTH themes,
   * because both tokens are theme-independent here. ⛔ Never an alpha suffix
   * on the token (`bg-[var(--color-primary)]/30` emits no CSS at all in this
   * Tailwind version); `color-mix` where a tint is wanted.
   */
  const activeAccent =
    "bg-[var(--color-primary)] text-[var(--color-primary-foreground,#ffffff)] border border-[var(--color-primary)] shadow-sm";
  const idle = emphasis
    // Full-strength text: this is the other CHOICE, not a disabled control.
    ? "text-themed border border-transparent hover:bg-[var(--surface-hover)]"
    : "text-themed-muted hover:text-themed";
  const activeClass = (t: SegmentedTabOption<T>) =>
    emphasis && t.accent ? activeAccent : active;
  // The label carries the ring because the input it wraps is `sr-only`; the
  // button variant keeps its own `focus-visible:` classes from `segment`.
  const labelRing =
    "inline-flex items-center justify-center cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)] has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-[var(--background)]";
  return (
    <div
      role={radio ? "radiogroup" : "group"}
      aria-label={ariaLabel}
      className={container}
    >
      {options.map((t) =>
        radio ? (
          <label
            key={t.value}
            className={`${segment} ${labelRing} ${value === t.value ? activeClass(t) : idle}`}
          >
            <input
              type="radio"
              className="sr-only"
              name={groupName}
              value={t.value}
              checked={value === t.value}
              disabled={disableButtons ? disabled : undefined}
              data-testid={testIdPrefix ? `${testIdPrefix}-${t.value}` : undefined}
              onChange={() => onChange(t.value)}
            />
            {t.label}
          </label>
        ) : (
          <button
            key={t.value}
            type="button"
            aria-pressed={value === t.value}
            disabled={disableButtons ? disabled : undefined}
            onClick={() => onChange(t.value)}
            className={`${segment} ${value === t.value ? activeClass(t) : idle}`}
          >
            {t.label}
          </button>
        ),
      )}
    </div>
  );
}

export interface CustomRangePickerProps {
  start: string;
  end: string;
  onStart: (v: string) => void;
  onEnd: (v: string) => void;
  disabled?: boolean;
  /** Accessible names; overridden where two pickers share one page. */
  startAriaLabel?: string;
  endAriaLabel?: string;
}

/**
 * Start–end date picker shown only when a `custom` range is active.
 *
 * Uses the app's OWN calendar popover (DateField → DateTimePicker), never the
 * browser's native `<input type="date">` — owner 2026-08-24: *"for custom time
 * on dashboard use calendar component"*. The cross-constraints are unchanged:
 * `start` caps the From field, `end` floors the To field, both inclusive at
 * day granularity exactly as the native `min`/`max` attributes were.
 */
export function CustomRangePicker({
  start,
  end,
  onStart,
  onEnd,
  disabled,
  startAriaLabel = "Custom range start",
  endAriaLabel = "Custom range end",
}: CustomRangePickerProps) {
  const labelCls =
    "flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className={labelCls}>
        <span>From</span>
        <DateField
          ariaLabel={startAriaLabel}
          value={start}
          max={end || undefined}
          disabled={disabled}
          onChange={onStart}
          size="sm"
          placeholder="Start date"
          className="min-w-[9.5rem]"
        />
      </label>
      <label className={labelCls}>
        <span>To</span>
        <DateField
          ariaLabel={endAriaLabel}
          value={end}
          min={start || undefined}
          disabled={disabled}
          onChange={onEnd}
          size="sm"
          placeholder="End date"
          className="min-w-[9.5rem]"
        />
      </label>
    </div>
  );
}

export interface CampaignFilterOption {
  id: string;
  name: string;
  /**
   * Section heading. Consecutive options with the same `group` render under
   * one label (the Inspiration filter: "Your UGC deals", then "All UGC deals
   * on Ripple"). Omitted everywhere else: one flat list.
   */
  group?: string;
}

export interface CampaignFilterSelectProps {
  /** Campaign list; empty → the control renders nothing. */
  options: ReadonlyArray<CampaignFilterOption>;
  /** Selected campaign id, or "" for "All campaigns". */
  value: string;
  onChange: (campaignId: string) => void;
  disabled?: boolean;
  /** Accessible name for the select. */
  ariaLabel?: string;
  /**
   * Width class for the trigger, replacing the dashboards' `max-w-[11rem]`
   * cap. The creator Videos card passes `max-w-full` so the chosen deal's
   * name reads in full.
   */
  className?: string;
  /** Extra classes for the wrapper (e.g. a full row on phones). */
  labelClassName?: string;
}

/**
 * Radix `Select` reserves `""` for "no selection", so "All UGC deals" rides a
 * sentinel that never leaves this component (precedent: VideosStep.tsx
 * `NO_DEAL_VALUE`). `onChange` still receives `""`.
 */
const ALL_DEALS_VALUE = "__all_deals__";
const ALL_DEALS_LABEL = "All UGC deals";

/**
 * Popup for a deal picker: scrolls past 22rem tall, and is at most 24rem wide
 * (the viewport's width on a phone) so the longest deal name cannot set it.
 * Shared with the Tracked competitors picker.
 */
export const DEAL_SELECT_CONTENT_CLASS =
  "max-h-[min(22rem,var(--radix-select-content-available-height))] max-w-[min(24rem,var(--radix-popper-available-width))]";

/**
 * Compact "All UGC deals / <name>" select shared by Top Videos, Latest Posts,
 * the creator Videos card and the Inspiration page (owner 2026-07-28: sorting
 * by campaign on every instance). The app's standard dropdown
 * (components/shadcn/select.tsx, the planner's UGC deal picker), never a
 * native <select> (owner, 2026-10-29: *"the selector ui and the popup for
 * selection is default, it should look like the other ones across the ui"*).
 */
export function CampaignFilterSelect({
  options,
  value,
  onChange,
  disabled,
  ariaLabel = "Filter by UGC deal",
  className = "max-w-[11rem]",
  labelClassName = "",
}: CampaignFilterSelectProps) {
  const triggerId = useId();
  if (options.length === 0) return null;
  // Consecutive runs of the same `group`, in the order given.
  const groups: { label?: string; items: CampaignFilterOption[] }[] = [];
  for (const o of options) {
    const last = groups[groups.length - 1];
    if (last && last.label === o.group) last.items.push(o);
    else groups.push({ label: o.group, items: [o] });
  }
  // An id no option carries (a deal that left the list) falls back to "All
  // UGC deals", as the native <select> did; Radix would render an empty
  // trigger.
  const picked = value ? options.find((o) => o.id === value) : undefined;
  const pickedLabel = picked?.name ?? ALL_DEALS_LABEL;
  return (
    <div className={cn("flex min-w-0 max-w-full items-center", labelClassName)}>
      {/* A real <label>: the trigger's name, with its text as the value. */}
      <label htmlFor={triggerId} className="sr-only">
        {ariaLabel}
      </label>
      <Select
        value={picked ? picked.id : ALL_DEALS_VALUE}
        disabled={disabled}
        onValueChange={(next) => onChange(next === ALL_DEALS_VALUE ? "" : next)}
      >
        <SelectTrigger
          id={triggerId}
          // The full name on hover: a long deal truncates in the trigger.
          title={pickedLabel}
          // `!block truncate` on the value span: the trigger's own
          // `line-clamp-1` + `whitespace-nowrap` clips a long name mid-letter
          // with no ellipsis. h-9 is the app's select height (SelectTrigger).
          className={cn(
            "w-auto min-w-0 gap-1.5 px-2.5 [&>span]:!block [&>span]:min-w-0 [&>span]:truncate",
            className,
          )}
        >
          <SelectValue />
        </SelectTrigger>
        {/* Capped so a long list (35+ deals on the Inspiration page) scrolls
            inside the popup, and so the longest name cannot stretch the popup
            far past its trigger: items truncate, full name in `title`. */}
        <SelectContent className={DEAL_SELECT_CONTENT_CLASS}>
          <SelectItem value={ALL_DEALS_VALUE}>{ALL_DEALS_LABEL}</SelectItem>
          {groups.map((g, i) => (
            <SelectGroup key={`${g.label ?? ""}-${i}`}>
              {g.label ? (
                <>
                  <SelectSeparator />
                  <SelectLabel>{g.label}</SelectLabel>
                </>
              ) : null}
              {g.items.map((c) => (
                <SelectItem key={c.id} value={c.id} title={c.name}>
                  <span className="block truncate">{c.name}</span>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
