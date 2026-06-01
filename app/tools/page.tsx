"use client";

import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { motion } from "framer-motion";
// Flame removed with the hidden "New Account Warmup" tool — (hidden: auto-warmup feature disabled in UI)
import { Globe, ArrowRight, Wrench } from "lucide-react";
import type { LucideIcon } from "lucide-react";

/**
 * Tools hub — a directory of standalone creator tools.
 *
 * Active tools link out to their route; tools that are not built yet render
 * as greyed-out cards with a "Coming Soon" badge so creators can see what is
 * on the way without being able to click through.
 */

interface Tool {
  name: string;
  description: string;
  icon: LucideIcon;
  /** Destination route — required for active tools, omitted for upcoming ones. */
  href?: string;
  /** When true the card is greyed out, non-interactive, and badged. */
  comingSoon?: boolean;
}

const TOOLS: readonly Tool[] = [
  {
    name: "Portfolio Maker",
    description:
      "Generate a bespoke, AI-built portfolio website for your UGC creator brand in minutes.",
    icon: Globe,
    href: "/portfolio-maker",
  },
  // (hidden: auto-warmup feature disabled in UI)
  // {
  //   name: "New Account Warmup",
  //   description:
  //     "Safely warm up brand-new Instagram and TikTok accounts before you start posting.",
  //   icon: Flame,
  //   comingSoon: true,
  // },
] as const;

export default function ToolsPage() {
  return (
    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="mb-8">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--surface-secondary)]">
            <Wrench className="h-[18px] w-[18px] text-themed" />
          </div>
          <h1 className="text-2xl font-bold text-themed">Tools</h1>
        </div>
        <p className="mt-2 text-themed-muted">
          Standalone tools to grow your UGC business.
        </p>
      </div>

      {/* Tool cards */}
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {TOOLS.map((tool) => (
          <ToolCard key={tool.name} tool={tool} />
        ))}
      </div>
    </div>
  );
}

function ToolCard({ tool }: { tool: Tool }) {
  const Icon = tool.icon;

  // ── Coming-soon: greyed out, not clickable ──────────────────────────────
  if (tool.comingSoon || !tool.href) {
    return (
      <GlassCard
        className="p-6 flex flex-col opacity-60 cursor-not-allowed select-none"
        aria-disabled="true"
      >
        <div className="flex items-start justify-between">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-secondary)] text-themed-dim">
            <Icon className="h-5 w-5" />
          </div>
          <span className="inline-flex items-center rounded-full bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
            Coming Soon
          </span>
        </div>
        <h2 className="mt-4 text-base font-semibold text-themed">{tool.name}</h2>
        <p className="mt-1.5 text-sm text-themed-muted">{tool.description}</p>
      </GlassCard>
    );
  }

  // ── Active tool: clickable card ─────────────────────────────────────────
  return (
    <Link href={tool.href} className="block group">
      <GlassCard
        className="p-6 flex flex-col h-full transition-colors group-hover:bg-[var(--surface-hover)]"
        whileHover={{ y: -3 }}
        transition={{ type: "spring", stiffness: 350, damping: 25 }}
      >
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-500/10 text-blue-500">
          <Icon className="h-5 w-5" />
        </div>
        <h2 className="mt-4 text-base font-semibold text-themed">{tool.name}</h2>
        <p className="mt-1.5 text-sm text-themed-muted">{tool.description}</p>
        <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 dark:text-blue-400">
          Open tool
          <motion.span
            className="inline-flex"
            initial={{ x: 0 }}
            whileHover={{ x: 3 }}
          >
            <ArrowRight className="h-4 w-4" />
          </motion.span>
        </span>
      </GlassCard>
    </Link>
  );
}
