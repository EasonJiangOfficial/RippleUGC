"use client";

/**
 * Tabs — the one tab bar (Ripple V2.1 · Signal · Grid · Klein).
 *
 * Unifies the two ~54-line implementations that existed, and BOTH are migrated
 * onto it by this unit (a third tabs implementation would be a failed unit):
 *
 *   • components/community/CommunityMemberTabs — icon + label, underline
 *     active state, horizontally scrollable → `variant="underline"`.
 *   • components/workspace/dashboard/WorkspacePeriodTabs — a compact segmented
 *     control → `variant="segmented"`.
 *
 * Both call sites keep their own logic (deep-link handling, the period list);
 * only the bar itself moved here. The primitive is CONTROLLED — neither caller
 * wanted internal state it could not override.
 *
 * A11y: `role="tablist"` + `role="tab"` + `aria-selected`, which is what
 * WorkspacePeriodTabs already shipped; CommunityMemberTabs gains it. Tabs stay
 * individually tab-reachable (no roving tabindex): a partial roving
 * implementation without arrow-key handling is worse than none, and the panels
 * these bars switch are owned by the callers, not by this component.
 *
 * V2.1: underline active = a 2px Klein rule (accent means action, selection,
 * focus and nav — nothing else). Segmented active = the Klein fill with its
 * white label, on a load-bearing `--border-strong` frame, radius 0 — the same
 * control the specimen's Day/Night switch uses.
 *
 * Typography (V2.2): both variants are SENTENCE CASE in the UI voice. The
 * segmented variant used to be `font-mono text-micro uppercase`, which made a
 * filter row ("ALL | UNREAD") read as a heading and compete with the real page
 * title. Micro-caps are for quiet, non-interactive labels — eyebrows, section
 * labels, column heads — never for a control. Segmented now sits at
 * `text-control` (12px), one step BELOW `body-sm` content, because a control
 * must not out-rank the content it acts on.
 *
 * V2.2 (control-scale lane): the UNDERLINE variant follows. It was 13px
 * `body-sm` — a CONTENT step — so a tab bar sat level with the copy it
 * switches. Both variants are `text-control` now; they differ in their active
 * treatment, not in their type size.
 */

import type { ComponentType, SVGProps } from "react";
import { cn } from "@/lib/utils";

export interface TabItem<T extends string = string> {
  id: T;
  label: string;
  /** Lucide (or any) icon component. Underline variant only. */
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
}

export type TabsVariant = "underline" | "segmented";

export interface TabsProps<T extends string = string> {
  items: readonly TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  variant?: TabsVariant;
  /** Accessible name for the tablist, e.g. "Time period". */
  label?: string;
  className?: string;
}

/** Class for one tab button. Exported so the contract is testable without a DOM. */
export function tabClass(variant: TabsVariant, active: boolean): string {
  if (variant === "segmented") {
    return cn(
      "px-3.5 py-1.5 text-control transition-colors duration-state ease-state",
      active
        ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
        : "text-themed-muted hover:text-themed",
    );
  }
  // V2.2 (control-scale lane): `text-control`, not `text-body-sm`. A tab is a
  // control, and the same argument that moved the segmented variant onto the
  // control step applies here — 13px is a CONTENT step, so an underline tab
  // sat level with the copy it switches. Both variants now share one control
  // size; the variants differ in their active treatment, not in their type.
  return cn(
    "inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-control font-medium transition-colors duration-state ease-state",
    active
      ? "border-[var(--color-primary)] text-themed"
      : "border-transparent text-themed-muted hover:text-themed",
  );
}

export function Tabs<T extends string = string>({
  items,
  value,
  onChange,
  variant = "underline",
  label,
  className,
}: TabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn(
        variant === "segmented"
          ? "inline-flex divide-x divide-[var(--border-strong)] border border-[var(--border-strong)]"
          : "flex gap-1 overflow-x-auto whitespace-nowrap border-b border-[var(--hairline)]",
        className,
      )}
    >
      {items.map(({ id, label: itemLabel, icon: Icon }) => {
        const active = id === value;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(id)}
            className={tabClass(variant, active)}
          >
            {variant === "underline" && Icon && <Icon className="h-4 w-4 shrink-0" />}
            {itemLabel}
          </button>
        );
      })}
    </div>
  );
}
