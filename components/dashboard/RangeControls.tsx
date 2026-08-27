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
 * flat field, and their labels onto the spec's micro-caps mono.
 */

import { tabClass } from "@/components/ui/Tabs";

export interface SegmentedTabOption<T extends string> {
  value: T;
  label: string;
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
  /** Extra classes on the group container (spacing only). */
  className?: string;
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
  className = "",
}: SegmentedTabsProps<T>) {
  const xs = size === "xs";
  const container = [
    "flex items-center p-0.5 surface-secondary transition-opacity",
    fill ? "w-full gap-0.5" : "flex-wrap gap-1",
    xs ? "rounded-md border border-themed" : "rounded-lg",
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
    xs ? "rounded-sm px-1.5 py-0.5 text-control" : "rounded-md px-2.5 py-1 text-xs",
  ].join(" ");
  return (
    <div role="group" aria-label={ariaLabel} className={container}>
      {options.map((t) => (
        <button
          key={t.value}
          type="button"
          aria-pressed={value === t.value}
          disabled={disableButtons ? disabled : undefined}
          onClick={() => onChange(t.value)}
          className={`${segment} ${
            value === t.value
              ? "bg-[var(--surface)] text-themed shadow-sm"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {t.label}
        </button>
      ))}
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
    "flex items-center gap-1.5 font-mono text-micro uppercase text-themed-muted";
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
}

/**
 * Compact "All campaigns / &lt;name&gt;" select shared by Top Videos and
 * Latest Posts (owner 2026-07-28: sorting by campaign on every instance).
 */
export function CampaignFilterSelect({
  options,
  value,
  onChange,
  disabled,
  ariaLabel = "Filter by UGC deal",
}: CampaignFilterSelectProps) {
  if (options.length === 0) return null;
  return (
    <label className="flex items-center gap-1.5">
      <span className="sr-only">{ariaLabel}</span>
      <select
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="glass-input max-w-[11rem] truncate px-2 py-1 text-body-sm disabled:opacity-60"
      >
        <option value="">All UGC deals</option>
        {options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}
