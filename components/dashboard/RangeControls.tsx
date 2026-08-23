"use client";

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
 */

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
}

/** Segmented pill control, styled like the Top-videos range tabs. */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  disabled,
  disableButtons = false,
}: SegmentedTabsProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`flex flex-wrap items-center gap-1 rounded-lg surface-secondary p-0.5 transition-opacity ${
        disabled ? "pointer-events-none opacity-60" : ""
      }`}
    >
      {options.map((t) => (
        <button
          key={t.value}
          type="button"
          aria-pressed={value === t.value}
          disabled={disableButtons ? disabled : undefined}
          onClick={() => onChange(t.value)}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] ${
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
}

/** Native start–end date inputs shown only when a `custom` range is active. */
export function CustomRangePicker({
  start,
  end,
  onStart,
  onEnd,
  disabled,
}: CustomRangePickerProps) {
  const inputCls =
    "rounded-md border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed focus:outline-none focus:ring-1 focus:ring-[var(--ring)] disabled:opacity-60";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-xs text-themed-dim">
        <span>From</span>
        <input
          type="date"
          aria-label="Custom range start"
          value={start}
          max={end || undefined}
          disabled={disabled}
          onChange={(e) => onStart(e.target.value)}
          className={inputCls}
        />
      </label>
      <label className="flex items-center gap-1.5 text-xs text-themed-dim">
        <span>To</span>
        <input
          type="date"
          aria-label="Custom range end"
          value={end}
          min={start || undefined}
          disabled={disabled}
          onChange={(e) => onEnd(e.target.value)}
          className={inputCls}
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
  ariaLabel = "Filter by campaign",
}: CampaignFilterSelectProps) {
  if (options.length === 0) return null;
  return (
    <label className="flex items-center gap-1.5 text-xs text-themed-dim">
      <span className="sr-only">{ariaLabel}</span>
      <select
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="max-w-[11rem] truncate rounded-md border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed focus:outline-none focus:ring-1 focus:ring-[var(--ring)] disabled:opacity-60"
      >
        <option value="">All campaigns</option>
        {options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}
