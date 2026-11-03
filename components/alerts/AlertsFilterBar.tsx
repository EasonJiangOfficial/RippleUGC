"use client";

/**
 * Sticky filter bar for the alerts pages — status (unread/all), group
 * (all/wins/needs-attention), creator, and a "Clear All" reset. Collapses to
 * a toggleable panel below 640px (the segmented controls don't fit).
 *
 * V2.1: the segmented buttons borrow `ui/Tabs`' exported `tabClass` so there is
 * exactly ONE segmented look in the app — but NOT its `role="tablist"` /
 * `role="tab"` semantics. These are filters over one list, not tabs switching
 * panels; `role="group"` + `aria-pressed` is the correct pattern and is what
 * the page's tests drive.
 *
 * V2.2 typography: every control in this bar — segmented buttons, the creator
 * select, "Clear All" and the mobile "Filters" disclosure — is sentence case at
 * `text-control` (12px). The segmented pair used to render "ALL | UNREAD" in
 * all-caps, which read as a heading and competed with the page title it sits
 * under. A filter is a control, not a label; caps stay on the quiet section
 * labels ("WINS 1", "NEEDS ATTENTION 2") where they belong.
 */
import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { tabClass } from "@/components/ui/Tabs";
import { cn } from "@/lib/utils";
import { SelectField } from "@/components/ui/SelectField";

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
      className="inline-flex divide-x divide-[var(--border-strong)] border border-[var(--border-strong)]"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onSelect(o.value)}
          className={cn(
            "rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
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
      {/* Standard dropdown, sized down to the Segmented controls beside it
          (26px tall, 12px text) so the bar reads as one row of controls. */}
      <SelectField
        aria-label="Filter by creator"
        value={filters.creatorId}
        onValueChange={(creatorId) => onChange({ ...filters, creatorId })}
        className="h-[26px] w-auto min-w-[140px] px-2.5 py-1 text-xs font-medium"
        options={[
          { value: "all", label: "All creators" },
          ...creators.map((c) => ({
            value: c.creatorId,
            label: c.name ?? "Unknown creator",
          })),
        ]}
      />
      {!isDefault && (
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_ALERTS_FILTERS })}
          className="text-control text-[var(--link)] transition-colors duration-state ease-state hover:underline"
        >
          Clear All
        </button>
      )}
    </>
  );

  return (
    <div className="sticky top-0 z-10 -mx-1 rounded-xl border border-themed px-3 py-2 surface-card">
      {/* ≥640px: inline controls */}
      <div className="hidden flex-wrap items-center gap-2 sm:flex">{controls}</div>

      {/* <640px: disclosure */}
      <div className="sm:hidden">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((p) => !p)}
          className="inline-flex h-8 items-center gap-1.5 border border-[var(--border-strong)] px-2.5 text-control text-themed-muted"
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
