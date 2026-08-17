"use client";

/**
 * WizardChrome — full-screen shell + shared motion primitives for the guided
 * first-campaign onboarding wizard.
 *
 * Owns the visual frame only (progress rail, step transitions, skip pill);
 * all data flow lives in app/onboarding/page.tsx and the Step* components.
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
                "h-2.5 rounded-full transition-colors duration-300",
                done && "w-2.5 bg-[var(--accent-fill)]",
                active && "w-7 bg-[var(--accent-fill)]",
                !done && !active && "w-2.5 bg-black/15 dark:bg-white/20",
              )}
            />
            {i < TOTAL_WIZARD_STEPS - 1 && (
              <div
                className={cn(
                  "h-0.5 w-3 sm:w-5 rounded-full transition-colors duration-300",
                  done ? "bg-[var(--accent-fill)]/60" : "bg-black/10 dark:bg-black/10 dark:bg-white/10",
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
    <div className="min-h-screen bg-gray-50 dark:bg-[var(--background)] flex flex-col">
      {/* Top bar */}
      <div className="sticky top-0 z-40 border-b border-themed bg-[color-mix(in_srgb,var(--background)_80%,transparent)] backdrop-blur-md">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
          <span className="text-sm font-semibold text-themed hidden sm:inline">
            Set up your first campaign
          </span>
          <ProgressRail current={step} />
          <span className="text-xs text-themed-dim whitespace-nowrap">
            {step}/{TOTAL_WIZARD_STEPS} · {label}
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
          "fixed bottom-6 right-6 z-50 flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-medium transition-all",
          "bg-[color-mix(in_srgb,var(--loud)_40%,transparent)] dark:bg-black/10 dark:bg-white/10 backdrop-blur-md text-[var(--accent-fill-label)]/80 hover:text-[var(--accent-fill-label)] hover:bg-[var(--scrim)] dark:hover:bg-white/20",
          "border border-white/10 shadow-lg",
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
      <div className="flex items-center gap-2 text-[var(--link)]">
        <Icon className="h-4 w-4" />
        <span className="text-xs font-semibold uppercase tracking-wider">{kicker}</span>
      </div>
      <h1 className="mt-2 text-2xl sm:text-3xl font-bold text-themed">{title}</h1>
      <p className="mt-2 text-themed-muted max-w-xl">{sub}</p>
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
    <p className="mt-4 text-sm text-[var(--color-danger)] dark:text-[var(--color-danger)]" role="alert">
      {message}
    </p>
  );
}
