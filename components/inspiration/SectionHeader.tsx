"use client";

import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Accent identity for an Inspiration section — drives the eyebrow + icon tint.
 * Palette consolidation (redesign finishing round item 3): every DECORATIVE
 * section identity is a shade of the brand blue — `amber` was only ever used
 * for decorative section labels ("Curated picks", never an actual warning),
 * so it now remaps to blue alongside the legacy `orange`/`violet` values.
 * `red` stays reserved as the genuine semantic-danger slot. The legacy union
 * members are kept so existing callsites compile without a rename.
 */
export type SectionAccent = "blue" | "amber" | "red" | "orange" | "violet";

const ACCENT: Record<
  "blue" | "red",
  { text: string; iconBg: string; icon: string; dot: string }
> = {
  blue: {
    text: "text-[var(--link)]",
    iconBg: "bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)]",
    icon: "text-[var(--link)]",
    dot: "bg-[var(--color-primary)]",
  },
  red: {
    text: "text-[var(--color-danger)]",
    iconBg: "bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)]",
    icon: "text-[var(--color-danger)]",
    dot: "bg-[var(--color-danger)]",
  },
};

/** Remap any accent to its on-palette equivalent (only `red` stays distinct). */
function resolveAccent(accent: SectionAccent): "blue" | "red" {
  if (accent === "red") return "red";
  return "blue";
}

interface SectionHeaderProps {
  /**
   * Short uppercase eyebrow label, e.g. "Ultra managed".
   *
   * OPTIONAL, and omitted by every section on the /inspiration page itself
   * (owner, 2026-08: "make the inspiration section more simple, remove the
   * subtext and mini text above the title", repeated for Trending now,
   * Tracked competitors, Popular creators and Trending formats). The prop
   * survives because <AllCreatorsSection> still passes one — that hub is an
   * ADMIN surface rendered from AdminInspirationTab and deliberately kept off
   * /inspiration (see creators-hub-consolidation.test.ts), so the owner's
   * screenshots never covered it and its label was not his to lose.
   */
  eyebrow?: string;
  /** Section title. Wrap one word in <em> for the display-font emphasis. */
  title: React.ReactNode;
  /** One-line supporting copy. */
  description: string;
  icon: LucideIcon;
  accent: SectionAccent;
  /** Optional content rendered on the right (counts, refresh, etc.). */
  meta?: React.ReactNode;
}

/**
 * Unified section header for the Inspiration page. Gives every section a
 * distinct identity via a tinted icon chip (plus, where one is supplied, an
 * accent-colored eyebrow) while keeping the title/description rhythm
 * consistent. With no `eyebrow` the title is the first line of the block.
 */
export function SectionHeader({
  eyebrow,
  title,
  description,
  icon: Icon,
  accent,
  meta,
}: SectionHeaderProps) {
  const a = ACCENT[resolveAccent(accent)];
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex items-start gap-3.5 min-w-0">
        <span
          className={cn(
            "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
            a.iconBg,
          )}
        >
          <Icon className={cn("h-5 w-5", a.icon)} aria-hidden />
        </span>
        <div className="min-w-0 space-y-1">
          {eyebrow && (
            <p
              className={cn(
                "flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em]",
                a.text,
              )}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", a.dot)} aria-hidden />
              {eyebrow}
            </p>
          )}
          <h2 className="text-xl font-semibold leading-tight text-themed [&_em]:font-display [&_em]:italic [&_em]:font-normal [&_em]:text-[1.08em]">
            {title}
          </h2>
          <p className="text-sm leading-relaxed text-themed-muted max-w-xl">
            {description}
          </p>
        </div>
      </div>
      {meta && <div className="shrink-0">{meta}</div>}
    </div>
  );
}
