"use client";

/**
 * Top-right ChartCard switcher. Same SegmentedTabs chrome as the analytics
 * time-range pills (and every other production segmented control).
 */
import type { ReactNode } from "react";
import {
  SegmentedTabs,
  type SegmentedTabOption,
} from "@/components/dashboard/RangeControls";

export function ChartCardTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  extra,
}: {
  options: ReadonlyArray<SegmentedTabOption<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  extra?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <SegmentedTabs
        options={options}
        value={value}
        onChange={onChange}
        ariaLabel={ariaLabel}
      />
      {extra}
    </div>
  );
}
