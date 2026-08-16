"use client";

import Link from "next/link";
import { Map, ArrowRight, CheckCircle2, Circle } from "lucide-react";
import { RoadmapJourneyTrack } from "@/components/community/RoadmapJourneyTrack";
import { DiscordJoinValuePanel } from "@/components/discord/DiscordJoinValuePanel";
import { useCreatorOnboardingRoadmap } from "./useCreatorOnboardingRoadmap";
import { withSpotlight } from "@/lib/spotlight";
import type {
  CreatorOnboardingRoadmap,
  CreatorOnboardingStep,
  CreatorOnboardingStepId,
} from "@/lib/creator/onboarding-roadmap-shared";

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
  initialRoadmap,
}: {
  compact?: boolean;
  /**
   * A roadmap the HOST already resolved server-side (app/roadmap/page.tsx).
   * Present ⇒ no client fetch and no loading frame, so the permanent roadmap
   * page paints its content on the first render and can never show the empty
   * card that started this whole report. Absent ⇒ the card fetches for itself,
   * exactly as the two inline placements always have.
   */
  initialRoadmap?: CreatorOnboardingRoadmap;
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
  const { roadmap, loading } = useCreatorOnboardingRoadmap(initialRoadmap);

  if (loading || !roadmap) return null;

  // "Complete" = every REQUIRED step is done. The Discord step is required, so
  // it counts here like any other — EXCEPT while Discord is giving us an
  // indeterminate answer, when the builder marks it `optional` and drops it
  // from done/total so an outage cannot strand the card below 100%.
  //
  // ⛔ TOMBSTONE: an `outstandingOptional` clause stood here for the few
  // minutes the Discord step was a permanent product-level "optional". It kept
  // the card alive past completion so the join prompt could not vanish. The
  // step is MANDATORY now (owner: "joining discord should just be mandatory
  // across all creators"), so an unjoined creator is never at `done >= total`
  // in the first place and the clause guarded nothing. It was REMOVED rather
  // than left, because a dead branch that resurrects a finished checklist
  // during an unrelated Discord outage is a bug waiting for its trigger. The
  // permanent home for the join CTA is /settings, which is always reachable.
  const complete = roadmap.done >= roadmap.total;

  // The Discord row, when it applies to this creator at all. `skipped` means
  // the membership check is unconfigured on this deployment, in which case
  // there is nothing to join and the panel must not appear.
  const discordStep = roadmap.steps.find((s) => s.id === "discord" && !s.skipped) ?? null;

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

      {complete && (
        <p className="mt-4 text-sm font-medium text-[var(--color-success)]">You&apos;re all set: full dashboard unlocked.</p>
      )}

      {/* ── WHY A FINISHED CHECKLIST STILL LISTS ITS STEPS (non-compact only) ──
          `compact` is the dense inline placement (the dashboard / Auto Poster
          sidebar summary), where a finished checklist has nothing left to say
          and one line is the right amount of space to spend — unchanged.

          NON-compact is now also the creator's PERMANENT roadmap page
          (app/roadmap/page.tsx), and a page whose entire body is one green
          sentence is the same "there is nothing here" the owner reported. The
          steps stay listed, ticked, so the page is a record of what onboarding
          was and a place their attached material keeps living, rather than a
          receipt that deletes the thing it is a receipt for.

          Live surfaces are untouched by this: CreatorWorkspaceHub renders
          `compact={!focusMode}`, and `focusMode` is `!planDone` — a complete
          roadmap always has the plan step done, so an inline card that is
          complete is always compact. */}
      {(!complete || !compact) && (
        <ul className="mt-4 space-y-2">
          {roadmap.steps.filter((s) => !s.skipped).map((step) => (
            <li
              key={step.id}
              data-testid={`onboarding-step-${step.id}`}
              data-optional={step.optional === true ? "true" : undefined}
              className="flex items-start gap-2 text-sm"
            >
              {step.completed ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]" />
              ) : (
                <Circle className="mt-0.5 h-4 w-4 shrink-0 text-themed-dim" />
              )}
              <div className="min-w-0 flex-1">
                <p className={step.completed ? "text-themed-dim line-through" : "text-themed"}>
                  {step.title}
                  {/* `optional` here means ONE thing: we could not get a
                      definitive answer from Discord, so this required step is
                      not being enforced right now (see the flag's docblock).
                      It is LABELLED rather than quietly uncounted, because an
                      unticked row next to "100%" with no explanation reads as a
                      broken checklist. "Not checked" is the honest word: it
                      says nothing about whether they joined. Typographic status
                      per the V2 spec: micro mono caps, no pill, and the word
                      carries the meaning without the colour. */}
                  {step.optional === true && (
                    <span className="ml-2 font-mono text-micro uppercase text-themed-dim">
                      Not checked
                    </span>
                  )}
                </p>
                {!step.completed && !compact && (
                  <p className="text-xs text-themed-muted">{step.description}</p>
                )}
              </div>
              {/* ⛔ TOMBSTONE: this briefly gave an `optional` step its own
                  permanent "Join" link, because a permanently-optional step is
                  never `nextStep` and would have rendered as dead text. The
                  Discord step is MANDATORY now, so it becomes `nextStep` on its
                  own and needs no special case; and in the one state where it
                  IS optional (Discord gave us no usable answer) there is
                  nothing useful to click anyway — the panel below renders the
                  honest state and a "Try again". Back to the original rule:
                  only the next step gets a link. */}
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

      {/* ── THE JOIN STEP'S ARGUMENT, IN PLACE ──────────────────────────────
          Rendered HERE rather than only behind the step's /settings link,
          because an OPTIONAL step has to earn its click: a one-line row that
          links away is how "encouraged" quietly becomes "ignored". The panel
          carries its own Connect / Join CTA, so the creator never has to leave
          this surface to act on it.

          Only when the panel can say something TRUE — `roadmap.discord` is
          resolved server-side and is absent on a fixture or a stale client, and
          an absent gate must render nothing rather than a guessed state.

          Suppressed in `compact` mode: that placement is a dense sidebar
          summary, where a four-row panel would dominate the four steps it is
          meant to sit beside. */}
      {!compact && discordStep && !discordStep.completed && (
        <div className="mt-4">
          <DiscordJoinValuePanel gate={roadmap.discord ?? null} />
        </div>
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
