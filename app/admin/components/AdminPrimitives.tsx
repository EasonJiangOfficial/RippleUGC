"use client";

import { motion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Toggle, type ToggleTone } from "@/components/ui/Toggle";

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
// don't have to be rewritten and so the default tone matches the app accent.
// New code should import `Toggle` directly.

interface AdminToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  /** Optional descriptive text under the label. */
  description?: string;
  /** Tone for the "on" state — defaults to the app accent. */
  tone?: ToggleTone;
  disabled?: boolean;
}

export function AdminToggle({
  checked,
  onChange,
  label,
  description,
  // Blue is the app's one chromatic accent (spec §6); a toggle IS an action
  // control, so the "on" state takes it. Emerald here was an admin-only hue.
  tone = "blue",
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
      /* Track on rung 1, active pill on rung 2 — elevates in both themes. */
      className="inline-flex items-center gap-1 rounded-xl border border-themed bg-[var(--surface)] p-1"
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
              "text-control relative inline-flex items-center gap-1.5 whitespace-nowrap rounded-md transition-colors duration-state ease-state",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]",
              size === "sm" ? "min-h-[28px] px-2.5" : "min-h-[32px] px-3",
              isActive
                ? "text-themed"
                : "text-themed-muted hover:text-themed",
            )}
          >
            {isActive && (
              <motion.span
                layoutId={`admin-segmented-${ariaLabel}`}
                className="absolute inset-0 -z-10 rounded-md bg-[var(--surface-secondary)] ring-1 ring-[var(--glass-border)]"
                transition={{ type: "spring", stiffness: 350, damping: 30 }}
              />
            )}
            {Icon && <Icon className="h-3.5 w-3.5" aria-hidden />}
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

export function AdminSubViewTabs<T extends string>({
  items,
  active,
  onChange,
  ariaLabel,
}: AdminSubViewTabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="inline-flex w-fit items-center gap-1 rounded-xl border border-themed bg-[var(--surface)] p-1"
    >
      {items.map((item) => {
        const isActive = item.id === active;
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onChange(item.id)}
            className={cn(
              "text-control relative inline-flex min-h-[32px] items-center gap-1.5 whitespace-nowrap rounded-md px-3 transition-colors duration-state ease-state",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]",
              isActive ? "text-themed" : "text-themed-muted hover:text-themed",
            )}
          >
            {isActive && (
              <motion.span
                layoutId={`admin-subview-${ariaLabel}`}
                className="absolute inset-0 -z-10 rounded-md bg-[var(--surface-secondary)] ring-1 ring-[var(--glass-border)]"
                transition={{ type: "spring", stiffness: 350, damping: 30 }}
              />
            )}
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
