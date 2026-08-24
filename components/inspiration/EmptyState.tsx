"use client";

import { motion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  /** Optional CTA — renders as a link button under the copy. */
  action?: { label: string; href: string };
  /** When true, the icon shows a slow ambient pulse — used for "gathering" states. */
  pulsing?: boolean;
  className?: string;
}

/**
 * Intentional empty state for Inspiration sections. Designed to read as a
 * deliberate "not yet" rather than a broken section — framed icon, calm copy,
 * and an optional next-step CTA.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  pulsing = false,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-themed surface-secondary px-6 py-10 text-center",
        className,
      )}
    >
      <div className="relative mb-3 flex h-10 w-10 items-center justify-center">
        {pulsing && (
          <motion.span
            className="absolute inset-0 rounded-md bg-themed-hover"
            animate={{ opacity: [0.5, 0.15, 0.5], scale: [0.92, 1.05, 0.92] }}
            transition={{ duration: 2.6, repeat: Infinity, ease: "easeInOut" }}
            aria-hidden
          />
        )}
        <span className="relative flex h-10 w-10 items-center justify-center rounded-md border border-themed bg-themed-hover">
          <Icon className="h-4 w-4 text-themed-dim" aria-hidden />
        </span>
      </div>
      <p className="text-sm font-semibold text-themed">{title}</p>
      <p className="mt-1 max-w-sm text-[13px] leading-relaxed text-themed-muted">
        {description}
      </p>
      {action && (
        <Link
          href={action.href}
          className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-[var(--color-primary)] px-4 py-2 text-[13px] font-medium text-[var(--color-primary-foreground)] transition-colors hover:bg-[var(--color-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
        >
          {action.label}
        </Link>
      )}
    </div>
  );
}
