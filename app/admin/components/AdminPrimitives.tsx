"use client";

import { motion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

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

interface AdminToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  /** Optional descriptive text under the label. */
  description?: string;
  /** Tone for the "on" state — defaults to brand primary (emerald). */
  tone?: "emerald" | "blue" | "danger";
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
  const onColor =
    tone === "emerald"
      ? "bg-emerald-500"
      : tone === "danger"
        ? "bg-red-500"
        : "bg-blue-600";

  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-xl p-2 -mx-2 transition-colors hover:bg-[var(--surface-hover)]",
        disabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
      )}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
          checked ? onColor : "bg-[var(--surface-secondary)] ring-1 ring-[var(--glass-border)]",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform",
            checked ? "translate-x-[22px]" : "translate-x-0.5",
          )}
        />
      </button>
      <div className="min-w-0">
        <p className="text-sm font-medium text-themed">{label}</p>
        {description && (
          <p className="mt-0.5 text-xs text-themed-muted">{description}</p>
        )}
      </div>
    </label>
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
      className="surface-secondary inline-flex items-center gap-1 rounded-xl border border-themed p-1"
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
              "relative inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60",
              size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm",
              isActive
                ? "text-themed"
                : "text-themed-muted hover:text-themed",
            )}
          >
            {isActive && (
              <motion.span
                layoutId={`admin-segmented-${ariaLabel}`}
                className="absolute inset-0 -z-10 rounded-lg bg-[var(--surface)] shadow-sm ring-1 ring-[var(--glass-border)]"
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
      className="surface-secondary inline-flex w-fit items-center gap-1 rounded-xl border border-themed p-1"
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
              "relative inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60",
              isActive ? "text-themed" : "text-themed-muted hover:text-themed",
            )}
          >
            {isActive && (
              <motion.span
                layoutId={`admin-subview-${ariaLabel}`}
                className="absolute inset-0 -z-10 rounded-lg bg-[var(--surface)] shadow-sm ring-1 ring-[var(--glass-border)]"
                transition={{ type: "spring", stiffness: 350, damping: 30 }}
              />
            )}
            <Icon className="h-4 w-4" aria-hidden />
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
