"use client";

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
}

/**
 * Horizontal niche filter chips with an "All" option. Shared by the Popular
 * Creators and Trending Formats sections.
 */
export function NicheFilterChips({
  niches,
  selectedId,
  onSelect,
}: NicheFilterChipsProps) {
  const chips: NicheOption[] = [{ id: "__all__", name: "All" }, ...niches];

  return (
    <div className="flex flex-wrap gap-2">
      {chips.map((chip) => {
        const isAll = chip.id === "__all__";
        const isSelected = isAll ? selectedId === null : selectedId === chip.id;
        return (
          <motion.button
            key={chip.id}
            type="button"
            onClick={() => onSelect(isAll ? null : chip.id)}
            whileTap={{ scale: 0.95 }}
            transition={{ type: "spring", stiffness: 400, damping: 25 }}
            className={cn(
              "rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors",
              isSelected
                ? "bg-blue-600 border-blue-600 text-white"
                : "surface-secondary border-themed text-themed-muted hover:text-themed",
            )}
          >
            {chip.name}
            {typeof chip.count === "number" && (
              <span
                className={cn(
                  "ml-1.5 text-xs",
                  isSelected ? "text-white/70" : "text-themed/40",
                )}
              >
                {chip.count}
              </span>
            )}
          </motion.button>
        );
      })}
    </div>
  );
}
