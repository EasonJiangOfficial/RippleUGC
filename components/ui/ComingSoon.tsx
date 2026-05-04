"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { Sparkles, ArrowLeft } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";

interface ComingSoonProps {
  readonly title?: string;
  readonly description?: string;
  readonly backHref?: string;
  readonly backLabel?: string;
}

/**
 * Full-page "coming soon" placeholder used wherever the posting feature is
 * gated off via POSTING_ENABLED. Keeps the visual language consistent with
 * the rest of the app (GlassCard, Inter, blue accent).
 */
export function ComingSoon({
  title = "Posting is coming soon",
  description = "We're polishing the post scheduling experience. You'll be able to create and schedule posts here again very soon.",
  backHref = "/dashboard",
  backLabel = "Back to dashboard",
}: ComingSoonProps) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut" }}
        className="w-full max-w-md"
      >
        <GlassCard className="text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-blue-600/10 text-blue-600 dark:text-blue-400">
            <Sparkles className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-semibold text-themed">{title}</h1>
          <p className="mt-2 text-sm text-themed-muted">{description}</p>
          <div className="mt-6 flex justify-center">
            <Link href={backHref}>
              <Button variant="primary" size="sm">
                <ArrowLeft className="mr-2 h-4 w-4" />
                {backLabel}
              </Button>
            </Link>
          </div>
        </GlassCard>
      </motion.div>
    </div>
  );
}

interface ComingSoonInlineProps {
  readonly className?: string;
  readonly message?: string;
}

/**
 * Compact inline variant for use inside greyed-out CTA cards/buttons. Renders
 * a subtle pill so users see *why* a control is disabled.
 */
export function ComingSoonBadge({
  className,
  message = "Coming soon",
}: ComingSoonInlineProps) {
  return (
    <span
      className={
        "inline-flex items-center gap-1 rounded-full bg-blue-600/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-blue-600 dark:text-blue-400 " +
        (className ?? "")
      }
    >
      <Sparkles className="h-3 w-3" />
      {message}
    </span>
  );
}
