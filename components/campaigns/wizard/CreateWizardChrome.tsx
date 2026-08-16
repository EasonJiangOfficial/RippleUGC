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
  createWizardStepLabel,
} from "@/components/campaigns/wizard/create-wizard-core";
import type { FulfilmentValue } from "@/components/campaigns/wizard/FulfilmentChoice";

// ─── Progress rail ──────────────────────────────────────────────────────────

interface ProgressRailProps {
  readonly current: number;
  /** Jump back to a completed step. Omitted (or a specific step disabled)
   *  while navigation must be frozen — see onStepClick's doc on CreateWizardShell. */
  readonly onStepClick?: (step: number) => void;
}

function ProgressRail({ current, onStepClick }: ProgressRailProps) {
  return (
    <div
      className="flex items-center gap-2"
      aria-label={`Step ${current} of ${TOTAL_CREATE_STEPS}`}
    >
      {CREATE_WIZARD_STEPS.map((s, i) => {
        const stepNo = i + 1;
        const done = stepNo < current;
        const active = stepNo === current;
        const clickable = done && !!onStepClick;
        const dot = (
          <motion.div
            layout
            className={cn(
              "h-2.5 rounded-full transition-colors duration-300",
              done && "w-2.5 bg-blue-500",
              active && "w-7 bg-blue-500",
              !done && !active && "w-2.5 bg-black/15 dark:bg-white/20",
            )}
          />
        );
        return (
          <div key={s.id} className="flex items-center gap-2">
            {clickable ? (
              <button
                type="button"
                onClick={() => onStepClick(stepNo)}
                aria-label={`Go to step ${stepNo}: ${s.label}`}
                className="rounded-full"
              >
                {dot}
              </button>
            ) : (
              dot
            )}
            {i < TOTAL_CREATE_STEPS - 1 && (
              <div
                className={cn(
                  "h-0.5 w-3 sm:w-5 rounded-full transition-colors duration-300",
                  done ? "bg-blue-500/60" : "bg-black/10 dark:bg-white/10",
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
  /** Step-1 choice: boosted swaps the accounts-step label to the partner call. */
  readonly fulfilment?: FulfilmentValue | null;
  /** "Back to campaigns" exit — abandons the wizard and returns to /campaigns. */
  readonly onExit: () => void;
  /**
   * Jump back to a COMPLETED step by clicking its dot — the natural
   * complement to each step's own Back button. Pass `undefined` (never a
   * no-op function) while the campaign-created/charge boundary must hold —
   * e.g. during the finish request — so a dot-click can't race a Finish
   * click the way a plain disabled prop wouldn't stop. Only dots for steps
   * BEFORE the current one render as clickable; the active/future dots never
   * do (this rail never lets you skip AHEAD).
   */
  readonly onStepClick?: (step: number) => void;
}

export function CreateWizardShell({
  step,
  children,
  fulfilment,
  onExit,
  onStepClick,
}: CreateWizardShellProps) {
  const label = createWizardStepLabel(step, fulfilment);
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-[var(--background)] flex flex-col">
      {/* Top bar */}
      <div className="sticky top-0 z-40 border-b border-themed bg-gray-50/80 dark:bg-[color-mix(in_srgb,var(--background)_80%,transparent)] backdrop-blur-md">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onExit}
            aria-label="Back to campaigns"
            className="flex items-center gap-1.5 text-sm font-medium text-themed-dim hover:text-themed transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
            <span className="hidden sm:inline">Cancel</span>
          </button>
          <ProgressRail current={step} onStepClick={onStepClick} />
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
