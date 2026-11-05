"use client";

/**
 * WizardChrome — full-screen shell + shared motion primitives for the guided
 * first-campaign onboarding wizard.
 *
 * Owns the visual frame only (progress rail, step transitions, skip control);
 * all data flow lives in app/onboarding/page.tsx and the Step* components.
 *
 * V2.1 (Signal · Grid · Klein): the rail is square ticks in the one pigment,
 * the shell sits on the cool neutral ground with no blur, the step kicker is
 * the micro mono caps label and the step title is `heading-1`. The old
 * translucent skip pill became a hard-edged secondary control — on a page
 * whose background it floats over, a `bg-black/40` + `text-white/80` pill had
 * no contrast guarantee at all.
 */

import React from "react";
import { motion, AnimatePresence, type Variants } from "framer-motion";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import {
  WIZARD_STEPS,
  TOTAL_WIZARD_STEPS,
} from "@/components/onboarding/wizard-core";

// ─── Motion variants (staggered reveals inside a step) ──────────────────────

export const stepListVariants: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.08, delayChildren: 0.05 } },
};

export const stepItemVariants: Variants = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: "easeOut" } },
};

// ─── Progress rail ──────────────────────────────────────────────────────────

function ProgressRail({ current }: { readonly current: number }) {
  return (
    <div className="flex items-center gap-2" aria-label={`Step ${current} of ${TOTAL_WIZARD_STEPS}`}>
      {WIZARD_STEPS.map((s, i) => {
        const stepNo = i + 1;
        const done = stepNo < current;
        const active = stepNo === current;
        return (
          <div key={s.id} className="flex items-center gap-2">
            <motion.div
              layout
              className={cn(
                "h-2.5 transition-colors duration-state ease-state",
                done && "w-2.5 bg-[var(--color-primary)]",
                active && "w-7 bg-[var(--color-primary)]",
                !done && !active && "w-2.5 bg-[var(--border-strong)]",
              )}
            />
            {i < TOTAL_WIZARD_STEPS - 1 && (
              <div
                className={cn(
                  "h-px w-3 transition-colors duration-state ease-state",
                  done ? "bg-[var(--color-primary)]" : "bg-[var(--hairline)]",
                )}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── Shell ──────────────────────────────────────────────────────────────────

export interface WizardShellProps {
  readonly step: number;
  readonly children: React.ReactNode;
  readonly onSkip: () => void;
  readonly skipping: boolean;
}

export function WizardShell({ step, children, onSkip, skipping }: WizardShellProps) {
  const label = WIZARD_STEPS[step - 1]?.label ?? "";
  return (
    <div className="min-h-screen bg-[var(--background)] flex flex-col">
      {/* Top bar */}
      <div className="sticky top-0 z-40 border-b border-themed bg-[var(--surface)]">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
          <span className="text-sm font-semibold text-themed hidden sm:inline whitespace-nowrap">
            Set up your first UGC deal
          </span>
          <ProgressRail current={step} />
          {/* The step label is an Inter eyebrow (11px, 600, 0.14em caps; owner
              2026-11-04 took mono off product UI). It is wider than the old
              10px mono: "2/6 · DEFAULT HASHTAGS & @MENTIONS" measures 275px.
              With 20px rail connectors (rail 258) the title (175) and gaps (32)
              left 253 of the 718px bar, so that label truncated at EVERY
              desktop width. The connectors are 12px at all sizes now (rail
              218, leaving 293), the name joins the counter from md, the title
              never wraps, and `truncate` stays as the floor. At 390px only
              "2/6" shows, as before. */}
          <span className="min-w-0 truncate nums text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
            {step}/{TOTAL_WIZARD_STEPS}
            <span className="hidden md:inline"> · {label}</span>
          </span>
        </div>
      </div>

      {/* Step content with slide/fade transitions */}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 py-10 pb-24">
          <AnimatePresence mode="wait">
            <motion.div
              key={step}
              initial={{ opacity: 0, x: 32 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -32 }}
              transition={{ duration: 0.3, ease: "easeOut" }}
            >
              {children}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      {/* Persistent skip — mirrors the old tour's escape hatch */}
      <button
        type="button"
        onClick={onSkip}
        disabled={skipping}
        className={cn(
          "fixed bottom-6 right-6 z-50 flex items-center gap-2 px-4 py-2.5 text-body-sm font-medium",
          "border border-[var(--border-strong)] bg-[var(--surface)] text-themed",
          "transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] active:translate-y-px",
          skipping && "opacity-50 cursor-not-allowed",
        )}
      >
        {skipping ? "Finishing..." : "Skip setup"} <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}

// ─── Step heading ───────────────────────────────────────────────────────────

export interface StepHeadingProps {
  readonly icon: LucideIcon;
  readonly kicker: string;
  readonly title: string;
  readonly sub: string;
}

export function StepHeading({ icon: Icon, kicker, title, sub }: StepHeadingProps) {
  return (
    <motion.div variants={stepItemVariants} className="mb-8">
      <div className="flex items-center gap-2 text-[var(--color-primary)]">
        <Icon className="h-4 w-4" />
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em]">{kicker}</span>
      </div>
      {/* ⚠️ `text-heading-2` (32px / 400), not a DISPLAY size.
            Owner, 2026-08-28: *"if theres any surfaces with that big ass ugly
            bolded font fix it"*. `.text-heading-1` is 48px at weight 700 and
            app/globals.css's own type scale classes it as a DISPLAY role — one
            of three allowed past the 590 weight ceiling BECAUSE they are 40px
            and up. This is a working screen, not a poster. Same change as
            components/ui/PageHeader.tsx. */}
      <h1 className="mt-2 text-heading-2 text-themed">{title}</h1>
      <p className="mt-2 text-body text-themed-muted max-w-xl">{sub}</p>
    </motion.div>
  );
}

// ─── Step action row ────────────────────────────────────────────────────────

export interface StepActionsProps {
  readonly primaryLabel: string;
  readonly onPrimary: () => void;
  readonly primaryDisabled?: boolean;
  readonly loading?: boolean;
  readonly onBack?: () => void;
  readonly secondaryLabel?: string;
  readonly onSecondary?: () => void;
}

export function StepActions({
  primaryLabel,
  onPrimary,
  primaryDisabled,
  loading,
  onBack,
  secondaryLabel,
  onSecondary,
}: StepActionsProps) {
  return (
    <motion.div variants={stepItemVariants} className="mt-8 flex items-center gap-3">
      {onBack && (
        <Button variant="ghost" size="md" onClick={onBack} disabled={loading}>
          <ChevronLeft className="mr-1 h-4 w-4" /> Back
        </Button>
      )}
      <Button
        variant="primary"
        size="md"
        onClick={onPrimary}
        disabled={primaryDisabled}
        isLoading={loading}
        className="min-w-[10rem]"
      >
        {primaryLabel}
        {!loading && <ChevronRight className="ml-1 h-4 w-4" />}
      </Button>
      {secondaryLabel && onSecondary && (
        <Button variant="ghost" size="md" onClick={onSecondary} disabled={loading}>
          {secondaryLabel}
        </Button>
      )}
    </motion.div>
  );
}

/** Inline error line under a step's form. */
export function StepError({ message }: { readonly message: string | null }) {
  if (!message) return null;
  return (
    <p className="mt-4 text-body-sm text-[var(--color-danger)]" role="alert">
      {message}
    </p>
  );
}
