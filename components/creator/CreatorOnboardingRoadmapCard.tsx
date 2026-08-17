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
 * with a clear, single destination control get an entry:
 *
 *  - "drive" ("Connect posting source") → the Auto Poster's Plan tab
 *    (default), where the sticky tab row's Connect posting source button
 *    lives (#924).
 *  - "campaign" ("Set up your campaign") → /campaigns is a thin redirect to
 *    /posts/create?tab=campaigns (UI cleanup batch 2); link straight to the
 *    resolved destination so the spotlight param survives the hop, and
 *    highlight the Campaigns tab in that same sticky tab row.
 *
 * "accounts" ("Connect your accounts") is intentionally NOT included: its
 * destination renders FOUR separate platform-connect buttons
 * (Instagram/TikTok/YouTube/Facebook) with no single "the" button to
 * highlight, so it keeps navigating with its plain step.href, unspotlit.
 */
const SPOTLIGHT_TARGETS: Partial<
  Record<CreatorOnboardingStepId, { href: string; targetId: string }>
> = {
  // The posting source moved INSIDE the accounts modal (Auto Poster redesign,
  // §8.4 — it is no longer a permanent header button), so this now flashes the
  // "Your accounts" button that opens it. Still a real, visible target.
  drive: { href: "/posts/create", targetId: "connect-posting-source" },
  // "campaign" no longer has a spotlight target: the Campaigns TAB was cut
  // (§4 — two tabs only) and /campaigns is its own route again, so there is no
  // control on the destination to flash. The step navigates with its plain
  // step.href, exactly as "accounts" already did.
};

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
