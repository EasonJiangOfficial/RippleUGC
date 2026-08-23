"use client";

/**
 * CreateWizardChrome — full-screen shell for the standard "create your own
 * campaign" wizard (app/campaigns/new/page.tsx).
 *
 * A deliberate SIBLING of components/onboarding/WizardChrome: it matches the
 * onboarding visual language (sticky progress rail, slide/fade step
 * transitions) but carries create-flow copy and its own six-step registry, and
 * offers a "Back to campaigns" exit instead of onboarding's "Skip setup" escape
 * hatch. Kept separate on purpose so the create flow can never destabilise the
 * onboarding funnel. The shared per-step primitives (StepHeading, StepActions,
 * StepError, motion variants) are reused from WizardChrome.
 */

import React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  CREATE_WIZARD_STEPS,
  TOTAL_CREATE_STEPS,
} from "@/components/campaigns/wizard/create-wizard-core";

// ─── Progress rail ──────────────────────────────────────────────────────────

function ProgressRail({ current }: { readonly current: number }) {
  return (
    // Hidden below `sm`: the rail plus the "N/6 · Label" chip do not both fit
    // in a 390px bar, and the chip was the half that got clipped. The chip
    // carries the same progress in words, so the rail is the one to drop.
    <div
      className="hidden sm:flex items-center gap-2"
      aria-label={`Step ${current} of ${TOTAL_CREATE_STEPS}`}
    >
      {CREATE_WIZARD_STEPS.map((s, i) => {
        const stepNo = i + 1;
        const done = stepNo < current;
        const active = stepNo === current;
        return (
          <div key={s.id} className="flex items-center gap-2">
            <motion.div
              layout
              className={cn(
                "h-2.5 rounded-full transition-colors duration-300",
                done && "w-2.5 bg-[var(--color-primary)]",
                active && "w-7 bg-[var(--color-primary)]",
                !done && !active && "w-2.5 bg-[var(--border-strong)]",
              )}
            />
            {i < TOTAL_CREATE_STEPS - 1 && (
              <div
                className={cn(
                  "h-0.5 w-3 sm:w-5 rounded-full transition-colors duration-300",
                  done ? "bg-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]" : "bg-[var(--surface-hover)]",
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

export interface CreateWizardShellProps {
  readonly step: number;
  readonly children: React.ReactNode;
  /** "Back to campaigns" exit — abandons the wizard and returns to /campaigns. */
  readonly onExit: () => void;
}

export function CreateWizardShell({
  step,
  children,
  onExit,
}: CreateWizardShellProps) {
  const label = CREATE_WIZARD_STEPS[step - 1]?.label ?? "";
  return (
    <div className="min-h-screen bg-[var(--background)] flex flex-col">
      {/* Top bar */}
      <div className="sticky top-0 z-40 border-b border-themed bg-[var(--background)]">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onExit}
            aria-label="Back to UGC deals"
            className="flex items-center gap-1.5 text-sm font-medium text-themed-dim hover:text-themed transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
            <span className="hidden sm:inline">Cancel</span>
          </button>
          <ProgressRail current={step} />
          <span className="text-xs text-themed-dim whitespace-nowrap">
            {step}/{TOTAL_CREATE_STEPS} · {label}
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
    </div>
  );
}
