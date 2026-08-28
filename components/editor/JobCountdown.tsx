"use client";

/**
 * components/editor/JobCountdown.tsx — the editor's deadline verdict, and the
 * one place that renders it.
 *
 * ═══ TIME PRESSURE HAS TO LOOK LIKE TIME PRESSURE ══════════════════════════
 * Owner: the deadline *"should read as time pressure"*, and a job with 23h left
 * and one with 40m left *"currently look identical"*. They did: both rendered
 * at `text-micro` in the muted tone, and only a single 4-hour threshold changed
 * the colour.
 *
 * Owner again, 2026-08-27: *"the time left is too small and needs to be made
 * more prominant mabye have it green with enough time, yellow with ok time,
 * then red if time is running out"*. So:
 *
 *   unknown  remainingMs === null   muted. NOT green — see below.
 *   ok       > 4h                   success token, 8% fill.
 *   warn     1h – 4h                warn token, 12% fill.
 *   danger   ≤ 1h / past due        danger token, 16% fill, AlertTriangle,
 *                                   plus a 2px inset edge on the whole card so
 *                                   the row reads as urgent from the scroll
 *                                   position, not just from the corner.
 *
 * ⚠️ NO THRESHOLD MOVED. The old `normal` band SPLIT into `unknown` + `ok`;
 * the ≤1h and <4h boundaries are byte-identical to what shipped before, so
 * nothing that was red is now yellow.
 *
 * ⚠️ `null` IS NEVER GREEN. "Claim window unknown" and "In progress" are not
 * "plenty of time". Painting an absent clock in the healthy colour is a claim
 * we cannot support, and it is the whole reason the old `normal` band had to
 * split rather than just gain a colour.
 *
 * ⚠️ ONE SIZE FOR EVERY BAND — `text-body-sm font-semibold`. The old
 * `urgency === "normal" ? "text-micro" : …` branch put the healthy state at
 * 10px muted grey, the smallest type on the card; that IS the owner's "too
 * small" report and it does not come back. The escalation is carried by
 * colour + fill + the icon swap, NOT by size: a heading-sized countdown fights
 * the job title it sits beside.
 *
 * ⚠️ EVERY FILL IS AN EXPLICIT `color-mix`. Tailwind 3.4 compiles
 * `bg-[var(--x)]/NN` to ZERO CSS, silently (see EditingJobsList.tsx:24-25).
 *
 * ⚠️ ONE COMPONENT FOR BOTH CLOCKS, deliberately. "Left to claim" and "to
 * deliver" are the same fact — how long until this job is taken away from you —
 * and they were previously two separate renderings that escalated differently
 * (the claim clock had a 4h threshold; the delivery clock had none at all and
 * sat in Klein until it was already past due). A second countdown is how they
 * drift apart again.
 *
 * Extracted out of the 3300-line EditorMarketplaceBoard because the jobs
 * queue groups its rows by the SAME verdict (`urgencyOf`) that colours the
 * card's rail — a card can never sit under a header its own rail disagrees
 * with only while there is exactly one function answering the question.
 */
import { AlertTriangle, Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

export type DeadlineUrgency = "unknown" | "ok" | "warn" | "danger";

export function urgencyOf(remainingMs: number | null): DeadlineUrgency {
  if (remainingMs === null) return "unknown";
  if (remainingMs <= 3600_000) return "danger";
  if (remainingMs < 4 * 3600_000) return "warn";
  return "ok";
}

const URGENCY_TEXT: Record<DeadlineUrgency, string> = {
  unknown: "text-themed-muted",
  ok: "text-[var(--color-success)]",
  warn: "text-[var(--color-warning)]",
  danger: "text-[var(--color-danger)]",
};

const URGENCY_FILL: Record<DeadlineUrgency, string> = {
  unknown: "bg-[var(--surface-secondary)]",
  ok: "bg-[color-mix(in_oklab,var(--color-success)_8%,transparent)]",
  warn: "bg-[color-mix(in_oklab,var(--color-warning)_12%,transparent)]",
  danger: "bg-[color-mix(in_oklab,var(--color-danger)_16%,transparent)]",
};

/**
 * The card's 2px status edge. Must be an inset box-shadow, never a
 * `border-l-2` — `.surface-card` sets the border SHORTHAND from a later
 * `@layer utilities` rule and would silently overwrite it.
 *
 * ⚠️ ONLY LIVE ROWS MAY WEAR THE `ok` EDGE. `DeliveredRow` and `LapsedRow` are
 * history; a green edge on them says "plenty of time" about a job that is
 * already over. They pass their own `className` and never read this map.
 *
 * ⚠️ THE `rtl:` HALF IS NOT DECORATION. `box-shadow` has no logical form — no
 * `shadow-s-*` exists — so the rail is the ONE leading edge in the editor
 * surface that a logical utility cannot flip for Urdu. The negative x offset
 * moves the same 2px to the right edge under `dir="rtl"`, which is the
 * leading edge there. Tailwind's `rtl:` variant compiles to
 * `:where([dir="rtl"], [dir="rtl"] *)`, so it follows the `dir` that
 * `EditorDirection` sets and needs no locale check of its own.
 */
export const URGENCY_EDGE: Record<DeadlineUrgency, string> = {
  unknown: "",
  ok: "shadow-[inset_2px_0_0_var(--color-success)] rtl:shadow-[inset_-2px_0_0_var(--color-success)]",
  warn: "shadow-[inset_2px_0_0_var(--color-warning)] rtl:shadow-[inset_-2px_0_0_var(--color-warning)]",
  danger: "shadow-[inset_2px_0_0_var(--color-danger)] rtl:shadow-[inset_-2px_0_0_var(--color-danger)]",
};

/** `36h` / `4h 20m` / `18m`. Deliberately coarse — a to-the-second countdown on
 *  a 24-hour window is noise, and it would make every screenshot non-reproducible. */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

export function Countdown({
  testId,
  remainingMs,
  kind,
}: {
  testId: string;
  remainingMs: number | null;
  kind: "claim" | "deliver";
}) {
  /**
   * ⚠️ `formatDuration` STAYS ENGLISH, and its output is INTERPOLATED rather
   * than concatenated. "4h 20m" is a compact unit notation, not prose, and the
   * function is exported and shared with EditorMarketplaceBoard, so it has no
   * hook to read a locale from. What moved is the SENTENCE around it, which is
   * the half whose word order actually differs between these languages.
   */
  const t = useEditorT("jobs");
  const urgency = urgencyOf(remainingMs);
  const Icon = urgency === "danger" ? AlertTriangle : Clock;
  const label =
    remainingMs === null
      ? kind === "claim"
        ? t("countdown.claim.unknown")
        : t("countdown.deliver.inProgress")
      : remainingMs <= 0
        ? kind === "claim"
          ? t("countdown.claim.closed")
          : t("countdown.deliver.pastDue")
        : t(
            kind === "claim" ? "countdown.claim.left" : "countdown.deliver.left",
            { duration: formatDuration(remainingMs) },
          );

  return (
    <span
      data-testid={testId}
      data-urgency={urgency}
      className={cn(
        // `max-w-full`, no `shrink-0`: the past-due labels are full sentences
        // and this sits in a flex row beside a `min-w-0` heading. Held at
        // max-content width they ran straight off the card edge at 390px — the
        // page did not scroll, the label was simply cut in half.
        //
        // ⚠️ `min-h-7`, NEVER `h-7`. `max-w-full` let the label WRAP, but a
        // fixed height then kept the pill one line tall and the second line
        // rendered OUTSIDE it, over the row beneath — "PAST DUE: THIS RETURNS
        // TO THE POOL" at 430px, in the danger tone, half out of its own
        // background. `rounded-lg` for the same reason: a wrapped lozenge
        // reads as a rendering fault.
        "inline-flex min-h-7 max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg px-2.5 py-1",
        "font-mono uppercase tabular-nums text-body-sm font-semibold",
        URGENCY_FILL[urgency],
        URGENCY_TEXT[urgency],
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {label}
    </span>
  );
}
