"use client";

import Link from "next/link";
import { Map, ArrowRight, CheckCircle2, Circle } from "lucide-react";
import { RoadmapJourneyTrack } from "@/components/community/RoadmapJourneyTrack";
import { useCreatorOnboardingRoadmap } from "./useCreatorOnboardingRoadmap";
import { withSpotlight } from "@/lib/spotlight";
import type { CreatorOnboardingStep, CreatorOnboardingStepId } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * Destination overrides for checklist CTAs that should spotlight a specific
 * control on the page they land on (owner directive 2026-07-22). Only steps
 * with a clear, single destination control ever get an entry.
 *
 * ── IT IS CURRENTLY EMPTY, AND THAT IS THE CORRECT STATE ───────────────────
 * All three entries it ever held have been retired, each for a reason worth
 * keeping legible:
 *
 *  - "campaign" ("Set up your campaign") → pointed at the Campaigns TAB in the
 *    Auto Poster's sticky tab row. That tab was cut (Auto Poster redesign §4 —
 *    two tabs only) and /campaigns became its own route again, so there was no
 *    control left on the destination to flash.
 *  - "drive" ("Connect posting source") → pointed at the Auto Poster's
 *    "Your accounts" button (`connect-posting-source`), which opens the modal
 *    the Drive watcher lives in (redesign §8.4). REMOVED 2026-08-08 because
 *    the STEP was removed: the owner dropped the Google Drive onboarding
 *    requirement ("I'm moving away from that onto just using Ripple"). The
 *    Drive feature and that button are both still there — see the tombstone in
 *    lib/creator/onboarding-roadmap-shared.ts.
 *  - "accounts" ("Connect your accounts") was never included: its destination
 *    renders FOUR separate platform-connect buttons (Instagram / TikTok /
 *    YouTube / Facebook) with no single "the" button to highlight.
 *
 * The map and `ctaHref` are KEPT rather than inlined so the next step that
 * earns a spotlight is one line of wiring, not a re-invention. The remaining
 * steps navigate with their plain `step.href`, which already carries the right
 * `?tab=` for the surface each one means (see the step definitions).
 *
 * NOTE: `useSpotlightTarget("connect-posting-source")` still lives on the Auto
 * Poster's "Your accounts" button (app/posts/create/page.tsx). It is now a
 * destination with no in-app source link — deliberately left in place because
 * it costs nothing, still works for a hand-built deep link, and ripping it out
 * is a different change from this one.
 */
const SPOTLIGHT_TARGETS: Partial<
  Record<CreatorOnboardingStepId, { href: string; targetId: string }>
> = {};

/** The href to navigate to for a checklist step's Start/Continue CTA. */
function ctaHref(step: CreatorOnboardingStep): string {
  const target = SPOTLIGHT_TARGETS[step.id];
  return target ? withSpotlight(target.href, target.targetId) : step.href;
}

export function CreatorOnboardingRoadmapCard({
  compact = false,
  alwaysShow = false,
}: {
  compact?: boolean;
  /**
   * Keep rendering the (completed) checklist in compact mode instead of
   * self-hiding. Default false preserves the original solo-creator behavior:
   * once onboarding is done there's nothing left to say, so the card
   * vanishes. A caller pairing this card with ANOTHER roadmap — e.g.
   * CreatorWorkspaceHub for a community member, alongside RoadmapNextUpCard —
   * sets this true so "Getting started" stays visible (owner 2026-07-22: a
   * community member must see BOTH their own roadmap and their community's,
   * not have the own one disappear the moment onboarding finishes).
   */
  alwaysShow?: boolean;
}) {
  const { roadmap, loading } = useCreatorOnboardingRoadmap();

  if (loading || !roadmap) return null;

  const complete = roadmap.done >= roadmap.total;

  // Self-hide ONLY when the checklist is actually finished.
  //
  // This used to read `!roadmap.focusMode && compact && !alwaysShow`, which
  // hid the card while steps were still outstanding. Two reasons that was
  // wrong, and the second is what made it a real bug:
  //
  //  1. `focusMode` is not a completion signal. It clears at the PLAN step
  //     (`focusMode: !planDone` in onboarding-roadmap-shared.ts) because that
  //     is where the plan-gated nav tabs unlock — owner directive 2026-07-17.
  //     It says nothing about the two steps that come after it.
  //  2. The only caller derives both flags from ONE variable:
  //     CreatorWorkspaceHub renders `compact={!focusMode}`. So `!focusMode`
  //     and `compact` were the same fact written twice — they flipped together,
  //     and the card could never render again once focus mode cleared.
  //
  // Reported symptom: a creator connected Google Drive and the roadmap
  // vanished. The Drive step links to /posts/create; rendering the planner
  // auto-POSTs /api/posts/ensure-daily; those placeholder rows are written
  // `status: "SCHEDULED"` (PostStatus has no DRAFT member), which completes
  // the "Open your planner" step, clears focusMode, and hid the entire card
  // with "Connect your accounts" and "Publish your first video" still to do.
  //
  // `compact` now means what its name says: render denser, not disappear.
  if (complete && !alwaysShow) return null;

  return (
    <div className="rounded-2xl surface-card p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Map className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
          <h3 className="truncate text-sm font-semibold text-themed">Getting started</h3>
        </div>
        <span className="shrink-0 text-sm font-bold tabular-nums text-themed">{roadmap.pct}%</span>
      </div>

      <RoadmapJourneyTrack trail={roadmap.trail} />

      {complete ? (
        <p className="mt-4 text-sm font-medium text-[var(--color-success)]">You&apos;re all set — full dashboard unlocked.</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {roadmap.steps.filter((s) => !s.skipped).map((step) => (
            <li key={step.id} className="flex items-start gap-2 text-sm">
              {step.completed ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]" />
              ) : (
                <Circle className="mt-0.5 h-4 w-4 shrink-0 text-themed-dim" />
              )}
              <div className="min-w-0 flex-1">
                <p className={step.completed ? "text-themed-dim line-through" : "text-themed"}>{step.title}</p>
                {!step.completed && !compact && (
                  <p className="text-xs text-themed-muted">{step.description}</p>
                )}
              </div>
              {!step.completed && roadmap.nextStep?.id === step.id && (
                <Link
                  href={ctaHref(step)}
                  className="shrink-0 text-xs font-medium text-[var(--color-primary)] hover:opacity-80"
                >
                  Start
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}

      {roadmap.nextStep && !complete && (
        <Link
          href={ctaHref(roadmap.nextStep)}
          className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-[var(--color-primary)] transition hover:opacity-80"
        >
          Continue: {roadmap.nextStep.title} <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  );
}
