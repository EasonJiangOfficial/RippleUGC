"use client";

import { useId } from "react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

export interface NicheOption {
  id: string;
  name: string;
  count?: number;
}

interface NicheFilterChipsProps {
  niches: NicheOption[];
  /** null = "All" selected */
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Optional label shown before the chips, e.g. "Niche". */
  label?: string;
}

/**
 * Horizontal niche filter chips with an "All" option. The active chip is
 * marked with a shared-layout pill that springs between selections. Scrolls
 * horizontally on narrow viewports instead of wrapping into a ragged block.
 */
export function NicheFilterChips({
  niches,
  selectedId,
  onSelect,
  label,
}: NicheFilterChipsProps) {
  const groupId = useId();
  const chips: NicheOption[] = [{ id: "__all__", name: "All" }, ...niches];

  return (
    <div className="flex items-center gap-3">
      {label && (
        <span className="hidden shrink-0 text-xs font-medium uppercase tracking-wider text-themed-dim sm:inline">
          {label}
        </span>
      )}
      <div
        role="tablist"
        aria-label={label ?? "Filter by niche"}
        className="-mx-1 flex flex-1 gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {chips.map((chip) => {
          const isAll = chip.id === "__all__";
          const isSelected = isAll
            ? selectedId === null
            : selectedId === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => onSelect(isAll ? null : chip.id)}
              className={cn(
                "relative shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors duration-150",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
                isSelected
                  ? "text-[var(--color-primary-foreground)]"
                  : "border border-themed text-themed-muted hover:bg-themed-hover hover:text-themed",
              )}
            >
              {isSelected && (
                <motion.span
                  layoutId={`niche-pill-${groupId}`}
                  className="absolute inset-0 rounded-full bg-[var(--color-primary)]"
                  transition={{ type: "spring", stiffness: 350, damping: 30 }}
                />
              )}
              <span className="relative flex items-center gap-1.5">
                {chip.name}
                {typeof chip.count === "number" && (
                  <span
                    className={cn(
                      // A FRAME, not a plate. The count used to sit on its own
                      // fill (`surface-secondary` / `bg-white/20`), which put a
                      // DIFFERENT backdrop behind the number than behind the
                      // label beside it — so the count always measured lower
                      // than its own label (5.06:1 vs 6.93:1 unselected; 3.43:1
                      // vs 5.05:1 on a mid-tone brand primary, i.e. sub-AA).
                      // Zero-count niches ("Design 0") read as dimmer still,
                      // because a single narrow glyph carries the least ink of
                      // anything on the bar. Removing the fill makes the number
                      // share its label's background, so the count's contrast
                      // EQUALS the label's by construction, in every theme and
                      // for every brand primary — it can never regress on its
                      // own again. The border is decorative only (it sits
                      // beside the glyphs, never behind them) and is what keeps
                      // the badge's shape. BOTH states carry a border for the
                      // same reason: identical box metrics, so the pill does
                      // not resize as selection moves along the row.
                      "rounded-full border px-1.5 text-[11px] tabular-nums",
                      isSelected
                        ? "border-[color-mix(in_srgb,var(--color-primary-foreground)_35%,transparent)] text-[var(--color-primary-foreground)]"
                        : "border-themed text-themed-muted",
                    )}
                  >
                    {chip.count}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
