"use client";

import type { WorkspacePeriod } from "@/lib/workspace/period";
import { cn } from "@/lib/utils";

const PERIODS: { value: WorkspacePeriod; label: string }[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
];

export interface WorkspacePeriodTabsProps {
  value: WorkspacePeriod;
  onChange: (period: WorkspacePeriod) => void;
  className?: string;
}

export function WorkspacePeriodTabs({
  value,
  onChange,
  className,
}: WorkspacePeriodTabsProps) {
  return (
    <div
      className={cn(
        "inline-flex rounded-xl border border-[var(--glass-border)] bg-[var(--surface-secondary)] p-1",
        className,
      )}
      role="tablist"
      aria-label="Time period"
    >
      {PERIODS.map((p) => {
        const active = value === p.value;
        return (
          <button
            key={p.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(p.value)}
            className={cn(
              "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
              active
                ? "bg-[var(--surface)] text-themed shadow-sm"
                : "text-[var(--glass-text-muted)] hover:text-themed",
            )}
          >
            {p.label}
          </button>
        );
      })}
    </div>
  );
}
