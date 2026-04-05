import React from "react";
import { cn } from "@/lib/utils";
import { motion, HTMLMotionProps } from "framer-motion";

interface GlassCardProps extends HTMLMotionProps<"div"> {
  children: React.ReactNode;
  className?: string;
  /** "glass" for overlays/modals, "surface" (default) for content cards */
  variant?: "surface" | "glass";
  /** @deprecated Use variant="glass" for modals instead */
  glowColor?: "primary" | "secondary" | "accent" | "none";
}

export const GlassCard = React.forwardRef<HTMLDivElement, GlassCardProps>(
  ({ children, className, variant = "surface", glowColor = "none", ...props }, ref) => {
    const isGlass = variant === "glass" || glowColor !== "none";

    return (
      <motion.div
        ref={ref}
        className={cn(
          "relative p-6",
          isGlass ? "glass-panel" : "surface-card",
          className
        )}
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut" }}
        whileTap={props.onClick ? { scale: 0.985 } : undefined}
        {...props}
      >
        {children}
      </motion.div>
    );
  }
);

GlassCard.displayName = "GlassCard";
