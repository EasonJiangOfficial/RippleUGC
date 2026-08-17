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
        "flex flex-col items-center justify-center rounded-[14px] border border-dashed border-themed surface-secondary px-6 py-14 text-center",
        className,
      )}
    >
      <div className="relative mb-4 flex h-14 w-14 items-center justify-center">
        {pulsing && (
          <motion.span
            className="absolute inset-0 rounded-2xl bg-themed-hover"
            animate={{ opacity: [0.5, 0.15, 0.5], scale: [0.92, 1.05, 0.92] }}
            transition={{ duration: 2.6, repeat: Infinity, ease: "easeInOut" }}
            aria-hidden
          />
        )}
        <span className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-themed-hover">
          <Icon className="h-6 w-6 text-themed-dim" aria-hidden />
        </span>
      </div>
      <p className="text-sm font-semibold text-themed">{title}</p>
      <p className="mt-1 max-w-xs text-sm leading-relaxed text-themed-muted">
        {description}
      </p>
      {action && (
        <Link
          href={action.href}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--color-primary)] px-4 py-2 text-sm font-semibold text-[var(--color-primary-foreground)] transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--focus)_60%,transparent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
        >
          {action.label}
        </Link>
      )}
    </div>
  );
}
