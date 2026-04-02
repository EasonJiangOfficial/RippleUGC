import React from "react";
import { cn } from "@/lib/utils";

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "success" | "warning" | "error" | "glass";
}

export const Badge = React.forwardRef<HTMLDivElement, BadgeProps>(
  ({ className, variant = "default", children, ...props }, ref) => {
    
    const variants = {
      default: "bg-black/5 dark:bg-white/10 text-themed border-themed",
      success: "bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 border-emerald-500/30",
      warning: "bg-amber-500/20 text-amber-600 dark:text-amber-300 border-amber-500/30",
      error: "bg-red-500/20 text-red-600 dark:text-red-300 border-red-500/30",
      glass: "bg-black/5 dark:bg-white/5 backdrop-blur-md text-themed border-themed",
    };

    return (
      <div
        ref={ref}
        className={cn(
          "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors",
          variants[variant],
          className
        )}
        {...props}
      >
        {children}
      </div>
    );
  }
);

Badge.displayName = "Badge";
