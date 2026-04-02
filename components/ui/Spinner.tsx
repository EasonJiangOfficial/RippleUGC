import React from "react";
import { cn } from "@/lib/utils";
import { motion } from "framer-motion";

export const Spinner = ({ className, size = "md" }: { className?: string; size?: "sm" | "md" | "lg" | "xl" }) => {
  const sizes = {
    sm: "w-4 h-4",
    md: "w-8 h-8",
    lg: "w-12 h-12",
    xl: "w-16 h-16",
  };

  return (
    <div className={cn("relative flex items-center justify-center", sizes[size], className)}>
      {/* Outer blurred ring */}
      <motion.div
        className="absolute inset-0 rounded-full border-2 border-transparent border-t-blue-500 border-r-blue-400 opacity-50 blur-[2px]"
        animate={{ rotate: 360 }}
        transition={{ duration: 1.5, repeat: Infinity, ease: "linear" }}
      />
      {/* Inner sharp ring */}
      <motion.div
        className="absolute inset-[2px] rounded-full border-2 border-black/10 dark:border-white/10 border-t-blue-600 dark:border-t-white shadow-[0_0_15px_rgba(37,99,235,0.3)] dark:shadow-[0_0_15px_rgba(255,255,255,0.5)]"
        animate={{ rotate: 360 }}
        transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
      />
    </div>
  );
};
