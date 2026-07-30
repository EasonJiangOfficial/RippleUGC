import React from "react";
import { cn } from "@/lib/utils";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * @deprecated Use RippleLoader (components/shadcn/ripple-loader.tsx)
 * directly in new code — variant="inline" for an in-flow spinner,
 * variant="drop" for a full-panel/page loading state. This wrapper is kept
 * only so the ~77 existing call sites rendering this component across the
 * app don't all need a mechanical touch; it now renders RippleLoader
 * internally instead of the old framer-motion double counter-rotating ring
 * (which hardcoded blue-500/600 instead of the themed --color-primary).
 */
const PX_BY_SIZE = {
  sm: 16,
  md: 32,
  lg: 48,
  xl: 64,
} as const;

/* Tailwind classes matching PX_BY_SIZE — kept on the outer box so every
 * existing call site's DOM footprint (layout reservation, centering,
 * surrounding grid/flex sizing) is unchanged; only what renders inside it is
 * new. */
const BOX_CLASS_BY_SIZE = {
  sm: "w-4 h-4",
  md: "w-8 h-8",
  lg: "w-12 h-12",
  xl: "w-16 h-16",
} as const;

export const Spinner = ({ className, size = "md" }: { className?: string; size?: "sm" | "md" | "lg" | "xl" }) => {
  return (
    <div className={cn("relative flex items-center justify-center", BOX_CLASS_BY_SIZE[size], className)}>
      <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={PX_BY_SIZE[size]} />
    </div>
  );
};
