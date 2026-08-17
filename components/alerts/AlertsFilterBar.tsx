"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * Sticky filter bar for the alerts pages — status (unread/all), group
 * (all/wins/needs-attention), creator, and a "Clear All" reset. Collapses to
 * a toggleable panel below 640px (the segmented controls don't fit).
 */
import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AlertsFilters {
  status: "unread" | "all";
  group: "all" | "wins" | "needs-attention";
  creatorId: string | "all";
}

export const DEFAULT_ALERTS_FILTERS: AlertsFilters = {
  status: "all",
  group: "all",
  creatorId: "all",
};

export interface CreatorOption {
  creatorId: string;
  name: string | null;
}

interface AlertsFilterBarProps {
  filters: AlertsFilters;
  creators: CreatorOption[];
  onChange: (next: AlertsFilters) => void;
}

function Segmented<T extends string>({
  value,
  options,
  onSelect,
  label,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onSelect: (v: T) => void;
  label: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex items-center gap-0.5 rounded-lg border border-themed p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onSelect(o.value)}
          className={cn(
            "rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--focus)_20%,transparent)]",
            value === o.value
              ? "bg-[var(--surface-secondary)] text-themed"
              : "text-themed-muted hover:text-themed",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function AlertsFilterBar({
  filters,
  creators,
  onChange,
}: AlertsFilterBarProps) {
  const [open, setOpen] = useState(false);
  const isDefault =
    filters.status === DEFAULT_ALERTS_FILTERS.status &&
    filters.group === DEFAULT_ALERTS_FILTERS.group &&
    filters.creatorId === DEFAULT_ALERTS_FILTERS.creatorId;

  const controls = (
    <>
      <Segmented
        label="Read status"
        value={filters.status}
        options={[
          { value: "all", label: "All" },
          { value: "unread", label: "Unread" },
        ]}
        onSelect={(status) => onChange({ ...filters, status })}
      />
      <Segmented
        label="Alert group"
        value={filters.group}
        options={[
          { value: "all", label: "All" },
          { value: "wins", label: "Wins" },
          { value: "needs-attention", label: "Needs attention" },
        ]}
        onSelect={(group) => onChange({ ...filters, group })}
      />
      <Select value={filters.creatorId || "__empty__"} onValueChange={(v) => onChange({ ...filters, creatorId: v })}>
        <SelectTrigger className="rounded-lg border border-themed bg-transparent px-2.5 py-1.5 text-xs font-medium text-themed-muted focus:outline-none focus:ring-2 focus:ring-[color-mix(in_srgb,var(--focus)_20%,transparent)]" aria-label="Filter by creator">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>

        <SelectItem value="all">All creators</SelectItem>
        {creators.map((c) => (
          <SelectItem key={c.creatorId} value={c.creatorId}>
            {c.name ?? "Unknown creator"}
          </SelectItem>
        ))}
              </SelectContent>
      </Select>
      {!isDefault && (
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_ALERTS_FILTERS })}
          className="text-xs font-medium text-[var(--link)] transition-colors hover:opacity-80"
        >
          Clear All
        </button>
      )}
    </>
  );

  return (
    <div className="sticky top-0 z-10 -mx-1 rounded-xl border border-themed bg-[var(--surface-primary,rgba(0,0,0,0.02))] px-3 py-2 backdrop-blur surface-card">
      {/* ≥640px: inline controls */}
      <div className="hidden flex-wrap items-center gap-2 sm:flex">{controls}</div>

      {/* <640px: disclosure */}
      <div className="sm:hidden">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((p) => !p)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          Filters
        </button>
        {open && (
          <div className="mt-2 flex flex-col items-start gap-2">{controls}</div>
        )}
      </div>
    </div>
  );
}
