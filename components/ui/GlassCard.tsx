import React from "react";
import { cn } from "@/lib/utils";
import { motion, HTMLMotionProps } from "framer-motion";

interface GlassCardProps extends HTMLMotionProps<"div"> {
  children: React.ReactNode;
  className?: string;
  glowColor?: "primary" | "secondary" | "accent" | "none";
}

export const GlassCard = React.forwardRef<HTMLDivElement, GlassCardProps>(
  ({ children, className, glowColor = "none", ...props }, ref) => {
    return (
      <div className="relative group">
        {glowColor !== "none" && (
          <div
            className={cn(
              "absolute -inset-0.5 rounded-2xl blur transition duration-1000 group-hover:duration-200",
              "opacity-0 dark:opacity-20 dark:group-hover:opacity-40",
              glowColor === "primary" && "bg-blue-600",
              glowColor === "secondary" && "bg-blue-500",
              glowColor === "accent" && "bg-blue-600"
            )}
          />
        )}
        <motion.div
          ref={ref}
          className={cn("glass-panel relative z-10 p-6", className)}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: "easeOut" }}
          {...props}
        >
          {children}
        </motion.div>
      </div>
    );
  }
);

GlassCard.displayName = "GlassCard";
