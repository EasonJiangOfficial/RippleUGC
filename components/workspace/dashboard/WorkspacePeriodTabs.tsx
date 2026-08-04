"use client";

import type { WorkspacePeriod } from "@/lib/workspace/period";
import { Tabs, type TabItem } from "@/components/ui/Tabs";

const PERIODS: readonly TabItem<WorkspacePeriod>[] = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
];

export interface WorkspacePeriodTabsProps {
  value: WorkspacePeriod;
  onChange: (period: WorkspacePeriod) => void;
  className?: string;
}

/** The period switcher. The bar itself is `components/ui/Tabs` (plan unit 0.5);
 *  this keeps only the period list, which is the part that is not generic. */
export function WorkspacePeriodTabs({
  value,
  onChange,
  className,
}: WorkspacePeriodTabsProps) {
  return (
    <Tabs
      items={PERIODS}
      value={value}
      onChange={onChange}
      variant="segmented"
      label="Time period"
      className={className}
    />
  );
}
