"use client";

import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Toggle, type ToggleTone } from "@/components/ui/Toggle";
import { tabClass } from "@/components/ui/Tabs";

/**
 * AdminPrimitives — small shared building blocks used across every admin
 * tab so each page renders the same toggles, segmented controls, and
 * sub-view switchers without re-implementing styles.
 *
 * Every primitive here threads brand tokens (`surface-secondary`,
 * `--color-primary`, `text-themed*`) and exposes the same focus ring
 * convention defined in `docs/DESIGN_SYSTEM.md` → "Focus States".
 */

// ─── Toggle (on/off switch) ─────────────────────────────────────────────────
//
// `AdminToggle` is a thin alias over the canonical `Toggle` component
// (`components/ui/Toggle.tsx`). It only exists so existing admin call sites
// don't have to be rewritten and so the default tone matches the admin
// palette (emerald). New code should import `Toggle` directly.

interface AdminToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  /** Optional descriptive text under the label. */
  description?: string;
  /** Tone for the "on" state — defaults to admin primary (emerald). */
  tone?: ToggleTone;
  disabled?: boolean;
}

export function AdminToggle({
  checked,
  onChange,
  label,
  description,
  tone = "emerald",
  disabled,
}: AdminToggleProps) {
  return (
    <Toggle
      checked={checked}
      onChange={onChange}
      label={label}
      description={description}
      tone={tone}
      disabled={disabled}
    />
  );
}

// ─── Segmented control (e.g. 7d / 30d / 90d range pickers) ──────────────────

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
}

interface AdminSegmentedProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  /** Accessible name for the control group. */
  ariaLabel: string;
  /** Compact size shrinks padding for inline-with-header usage. */
  size?: "sm" | "md";
}

/**
 * The V2.1 segmented control: a load-bearing `--border-strong` frame, hairline
 * dividers between cells, radius 0, and the active cell filled with Klein and
 * labelled in its contrast-measured white — the same control the design-language
 * specimen's Day/Night switch uses. The per-cell classes come from
 * `tabClass("segmented", …)` in `components/ui/Tabs`, so admin cannot drift.
 *
 * Gone: the `layoutId` spring pill, its `shadow-sm` and its ring. A sliding
 * plate is ambience, and depth here is the frame (visual spec § Space, edge,
 * depth). Icons are still rendered — ui/Tabs' segmented variant has no icon
 * slot, which is the one reason this is not simply `<Tabs variant="segmented">`.
 */
export function AdminSegmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = "md",
}: AdminSegmentedProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="inline-flex w-fit divide-x divide-[var(--border-strong)] border border-[var(--border-strong)]"
    >
      {options.map((opt) => {
        const isActive = opt.value === value;
        const Icon = opt.icon;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onChange(opt.value)}
            className={cn(
              tabClass("segmented", isActive),
              "inline-flex items-center gap-1.5 whitespace-nowrap",
              size === "sm" && "px-2.5 py-1",
            )}
          >
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

// ─── Sub-view tabs (used inside admin tabs like Inspiration / Portfolio) ────

export interface SubViewItem<T extends string> {
  id: T;
  label: string;
  icon: LucideIcon;
}

interface AdminSubViewTabsProps<T extends string> {
  items: readonly SubViewItem<T>[];
  active: T;
  onChange: (next: T) => void;
  ariaLabel: string;
}

/**
 * Sub-view switcher. This WAS a second, byte-similar copy of `AdminSegmented`
 * — same tablist, same pill, different prop names (`items/active` rather than
 * `options/value`) and a required icon. It is now an adapter over the one
 * implementation, so the two controls can never diverge again. The prop shape
 * is unchanged, so no call site moved.
 */
export function AdminSubViewTabs<T extends string>({
  items,
  active,
  onChange,
  ariaLabel,
}: AdminSubViewTabsProps<T>) {
  return (
    <AdminSegmented
      options={items.map(({ id, label, icon }) => ({ value: id, label, icon }))}
      value={active}
      onChange={onChange}
      ariaLabel={ariaLabel}
    />
  );
}
