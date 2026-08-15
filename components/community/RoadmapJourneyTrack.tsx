"use client";

/**
 * The roadmap "journey trail" — a horizontal milestone track. Connected nodes
 * along a path: done = filled accent + check, you-are-here = ringed, overdue =
 * warning, upcoming = hollow; traveled segments fill in the community's brand
 * accent (--color-primary), ending at a 🏁 flag that lights up at 100%.
 *
 * Status conveyed by shape + icon (not color alone). Nodes stagger-reveal on
 * mount; respects prefers-reduced-motion. Shared by the creator-dashboard
 * "next-up" card and the member roadmap view.
 */
import { Fragment } from "react";
import { motion, useReducedMotion, type Variants } from "framer-motion";
import { Flag, Check } from "lucide-react";

type NodeStatus = "done" | "overdue" | "due" | "upcoming";
export interface TrailNode {
  status: NodeStatus;
  completed: boolean;
}

export function RoadmapJourneyTrack({ trail }: { trail: TrailNode[] }) {
  const reduce = useReducedMotion();
  if (trail.length === 0) return null;

  // First not-done step = "you are here". -1 ⇒ everything done.
  const activeIdx = trail.findIndex((t) => !t.completed);

  const container: Variants = {
    hidden: {},
    show: { transition: { staggerChildren: reduce ? 0 : 0.035 } },
  };
  const item: Variants = {
    hidden: reduce ? {} : { opacity: 0, scale: 0.5 },
    show: {
      opacity: 1,
      scale: 1,
      transition: { type: "spring", stiffness: 500, damping: 30 },
    },
  };

  return (
    <motion.div
      className="flex items-center"
      variants={container}
      initial="hidden"
      animate="show"
      aria-hidden
    >
      {trail.map((node, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <span
              className={`h-0.5 flex-1 ${trail[i - 1].completed ? "bg-[var(--color-primary)]" : "surface-secondary"}`}
            />
          )}
          <motion.span variants={item} className="shrink-0">
            <Dot node={node} active={i === activeIdx} />
          </motion.span>
        </Fragment>
      ))}
      <span
        className={`h-0.5 flex-1 ${trail[trail.length - 1].completed ? "bg-[var(--color-primary)]" : "surface-secondary"}`}
      />
      <motion.span variants={item} className="shrink-0">
        <FinishFlag reached={activeIdx === -1} />
      </motion.span>
    </motion.div>
  );
}

function Dot({ node, active }: { node: TrailNode; active: boolean }) {
  if (node.completed) {
    return (
      <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-primary)] text-[var(--color-primary-foreground)]">
        <Check className="h-2.5 w-2.5" strokeWidth={3} />
      </span>
    );
  }
  if (node.status === "overdue") {
    return (
      <span className="inline-block h-3 w-3 rounded-full bg-red-500 ring-4 ring-[color-mix(in_srgb,var(--color-danger)_15%,transparent)]" />
    );
  }
  if (active) {
    return (
      <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-[var(--color-primary)] bg-[var(--surface)] ring-4 ring-[color-mix(in_srgb,var(--color-primary)_15%,transparent)]" />
    );
  }
  return (
    <span
      className={`inline-block h-2.5 w-2.5 rounded-full border-2 surface-secondary ${node.status === "due" ? "border-[var(--color-warning)]" : "border-themed"}`}
    />
  );
}

function FinishFlag({ reached }: { reached: boolean }) {
  return (
    <span
      className={`inline-flex h-5 w-5 items-center justify-center rounded-full ${reached ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]" : "surface-secondary text-themed-dim"}`}
    >
      <Flag className="h-3 w-3" />
    </span>
  );
}
