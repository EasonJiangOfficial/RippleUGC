"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Map as MapIcon, Check, ChevronDown, Lock } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RoadmapJourneyTrack } from "@/components/community/RoadmapJourneyTrack";
import { DiscordJoinValuePanel } from "@/components/discord/DiscordJoinValuePanel";
import { gateActionHref } from "@/components/discord/AutoEditGateNotice";
import { useCreatorOnboardingRoadmap } from "./useCreatorOnboardingRoadmap";
import { withSpotlight } from "@/lib/spotlight";
import { CreatorStepVideo } from "./CreatorStepVideo";
import { CreatorStepMediaBlock } from "./CreatorStepMediaBlock";
import type {
  CreatorOnboardingRoadmap,
  CreatorOnboardingStep,
  CreatorOnboardingStepId,
  CreatorStepState,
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

/** Discord Start must begin the join, not dump the creator on /settings. */
function discordStepHref(gate: CreatorOnboardingRoadmap["discord"]): string {
  if (gate && !gate.allowed) return gateActionHref(gate);
  return "#discord-join-value-panel";
}

/**
 * THE FAIL-OPEN READING OF `state`, in one place.
 *
 * Absent means `current`, never `locked` — see the field's docblock. A padlock
 * that appears because a fixture (or a half-loaded fetch) said nothing is the
 * exact failure `navLockStep` already fails open to avoid.
 */
function stateOf(step: CreatorOnboardingStep): CreatorStepState {
  return step.state ?? "current";
}

function StepActionLink({
  step,
  roadmap,
  className,
  children,
}: {
  step: CreatorOnboardingStep;
  roadmap: CreatorOnboardingRoadmap;
  className: string;
  children: ReactNode;
}) {
  const href = step.id === "discord" ? discordStepHref(roadmap.discord) : ctaHref(step);
  const offsite = href.startsWith("http");
  if (step.id === "discord") {
    return (
      <a
        href={href}
        data-testid="roadmap-discord-start"
        className={className}
        {...(offsite ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      >
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}

export function CreatorOnboardingRoadmapCard({
  compact = false,
  alwaysShow = false,
  initialRoadmap,
}: {
  compact?: boolean;
  /** Server-resolved roadmap for /roadmap — skips the empty loading frame. */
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
  const { roadmap, loading, reload } = useCreatorOnboardingRoadmap(initialRoadmap);
  const reduceMotion = useReducedMotion();

  // ═══ ONE OPEN ROW, AND IT IS ONE PIECE OF STATE ═══════════════════════════
  // Owner, 2026-09-04: *"The step should be expandable and it should only
  // expand to show the video if the person is on that step… I don't want the
  // onboarding thing to look kind of bloated."*
  //
  // Holding the open row as a single id is what makes "one open row" true by
  // construction rather than by discipline — including on a hand-built fixture
  // where EVERY step reads `current` through the fail-open above.
  const [openId, setOpenId] = useState<string | null>(null);
  const [checkingOff, setCheckingOff] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement | null>());

  const visible = (roadmap?.steps ?? []).filter((s) => !s.skipped);
  // `nextStep` is the builder's own answer to "which row is the creator on"
  // (first non-skipped, non-optional, `current` step). The fallback covers the
  // one shape it cannot express: every REQUIRED step done with an optional one
  // — today `publish` — still open.
  const currentId =
    roadmap?.nextStep?.id ?? visible.find((s) => stateOf(s) === "current")?.id ?? null;

  // Follow the server: whenever the current row MOVES (a finish, a check-off,
  // a re-fetch), close what was open, open the new row, and bring it into view.
  // Not on every render — a creator who deliberately collapsed the row, or
  // opened a finished one to replay its video, keeps their choice.
  const lastCurrent = useRef<string | null>(null);
  useEffect(() => {
    if (currentId === lastCurrent.current) return;
    const first = lastCurrent.current === null;
    lastCurrent.current = currentId;
    setOpenId(currentId);
    if (first || currentId === null) return;
    // The very first open is where the creator already is; only a MOVE scrolls.
    rowRefs.current.get(currentId)?.scrollIntoView?.({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "nearest",
    });
  }, [currentId, reduceMotion]);

  const markAsDone = useCallback(
    async (stepId: string) => {
      setCheckingOff(stepId);
      try {
        // The server is the sequence, so the answer to BOTH outcomes is the
        // same one, and it is in the `finally` below: re-fetch, and let the row
        // re-state the truth. Only the ACCEPTED tick used to reload, which
        // meant a refusal (a tick-ahead, a video the server does not agree is
        // finished) changed nothing on screen at all — the creator pressed a
        // button and the page sat there.
        await fetch(
          `/api/creator/onboarding-roadmap/steps/${encodeURIComponent(stepId)}/complete`,
          { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
        );
      } catch {
        // A network error is the same: nothing local to correct, and the
        // re-fetch is what tells the creator whether the tick landed.
      } finally {
        setCheckingOff(null);
        reload();
      }
    },
    [reload],
  );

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
  // in the first place and the clause guarded nothing.
  const complete = roadmap.done >= roadmap.total;

  // Self-hide ONLY when the checklist is actually finished. `compact` means
  // render denser, not disappear — see the 2026-08-01 regression in the tests
  // (a creator connected Drive and the whole card vanished with two steps left).
  if (complete && !alwaysShow) return null;


  const currentStep = currentId ? (visible.find((s) => s.id === currentId) ?? null) : null;

  return (
    <div className="rounded-2xl surface-card p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <MapIcon className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
          <h3 className="truncate text-sm font-semibold text-themed">Getting started</h3>
        </div>
        <span className="shrink-0 text-sm font-bold tabular-nums text-themed">{roadmap.pct}%</span>
      </div>

      <RoadmapJourneyTrack trail={roadmap.trail} />

      {complete && (
        <p className="mt-4 text-sm font-medium text-[var(--color-success)]">You&apos;re all set: full dashboard unlocked.</p>
      )}

      {/* ═══ COMPACT: THE CURRENT STEP, AND NOTHING ELSE ═════════════════════
          Owner: *"I don't want the onboarding thing to look kind of bloated."*
          The dense placement is a summary beside other blocks, so it names the
          one row the creator is on and links to it. No accordion, no video, no
          list of everything still to come. */}
      {compact && !complete && currentStep && (
        <div data-testid="roadmap-compact-current" className="mt-4 flex items-start gap-2 text-sm">
          <span className="min-w-0 flex-1 text-themed">{currentStep.title}</span>
          <StepActionLink
            step={currentStep}
            roadmap={roadmap}
            className="shrink-0 text-xs font-medium text-[var(--color-primary)] hover:opacity-80"
          >
            Start
          </StepActionLink>
        </div>
      )}

      {!compact && (
        <ul className="mt-4 divide-y divide-[var(--hairline)]">
          {visible.map((step) => {
            const state = stateOf(step);
            const locked = state === "locked" && step.canCheckOff !== true;
            const open = openId === step.id && !locked;
            return (
              <li
                key={step.id}
                ref={(el) => {
                  rowRefs.current.set(step.id, el);
                }}
                data-testid={`onboarding-step-${step.id}`}
                data-state={state}
                data-open={open ? "true" : undefined}
                data-optional={step.optional === true ? "true" : undefined}
              >
                <button
                  type="button"
                  // A locked row stays FOCUSABLE (aria-disabled, not disabled)
                  // so its one-line reason can be read with a keyboard as well
                  // as a pointer. It just does not open.
                  aria-disabled={locked ? true : undefined}
                  aria-expanded={locked ? undefined : open}
                  // The reason is the whole point of a row you cannot press,
                  // so it is DESCRIBED, not merely drawn beside the title.
                  aria-describedby={locked ? `onboarding-step-lock-reason-${step.id}` : undefined}
                  onClick={() => {
                    if (locked) return;
                    setOpenId(open ? null : step.id);
                  }}
                  // ⛳ `min-h-14 py-3`, NOT `h-14` (2026-09-05). The owner
                  // renamed one step to "How boosted versus normal UGC deals
                  // and credits work"; at 390px a fixed-height row with a
                  // truncating title rendered that as "How boosted versus
                  // normal U…", which hides the half of the name that says
                  // what the step is for. The row grows instead.
                  className="group flex min-h-14 w-full items-center gap-3 py-3 text-left"
                >
                  {state === "done" ? (
                    <Check
                      className="h-4 w-4 shrink-0 text-[var(--color-success)]"
                      aria-hidden="true"
                    />
                  ) : locked ? (
                    <Lock className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden="true" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="h-4 w-4 shrink-0 rounded-full border border-[var(--color-primary)]"
                    />
                  )}

                  <span
                    className={`min-w-0 flex-1 text-sm ${
                      locked ? "text-themed-dim" : "text-themed"
                    }`}
                  >
                    {step.title}
                    {/* ⚠️ `optional` HAS TWO PRODUCERS, AND ONLY ONE OF THEM
                        MEANS "not checked".

                        · discord  — set when the membership call gave an
                          INDETERMINATE answer, so a required step is not being
                          enforced right now. That is what this badge says.
                        · publish  — set PERMANENTLY (the builder's own
                          `optional: true`) because publishing is a checklist
                          item that never blocks. Nothing failed to be checked.

                        Badging the second one printed "Publish your first video
                        NOT CHECKED" on a row that was ALSO wearing a padlock:
                        two contradictory statuses on one line, and a label that
                        lied about why. So the badge is tied to the step it was
                        written for, not to the flag two steps share. */}
                    {step.id === "discord" && step.optional === true && (
                      <span className="ml-2 font-mono text-micro uppercase text-themed-dim">
                        Not checked
                      </span>
                    )}
                  </span>

                  {locked ? (
                    <span
                      id={`onboarding-step-lock-reason-${step.id}`}
                      data-testid={`onboarding-step-lock-reason-${step.id}`}
                      // ⚠️ `sr-only` under `sm`, and it is a layout fix rather
                      // than a preference: as an ordinary span it HOLDS ITS
                      // WIDTH while invisible, so at 390px it ate the title
                      // column and every locked row read "Connect y…", "Find
                      // your i…".
                      //
                      // It was `hidden` at first, which fixed the layout by
                      // deleting the sentence — a keyboard or screen-reader user
                      // on a narrow window got a padlock and no reason at all.
                      // `sr-only` takes the span out of FLOW instead of out of
                      // the DOM, so the layout is fixed and `aria-describedby`
                      // above still has something to read at every width.
                      className="sr-only shrink-0 text-xs text-themed-muted transition-opacity duration-state ease-state sm:not-sr-only sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-visible:opacity-100"
                    >
                      {/* "steps", plural: the row five below the current one has
                          a locked step above it too, so "the step above" named
                          something the creator equally could not do. */}
                      Finish the steps above first
                    </span>
                  ) : (
                    <ChevronDown
                      aria-hidden="true"
                      className={`h-4 w-4 shrink-0 text-themed-dim transition-transform duration-state ease-state ${
                        open ? "rotate-180" : ""
                      }`}
                    />
                  )}
                </button>

                <AnimatePresence initial={false}>
                  {open && (
                    <motion.div
                      key={`${step.id}-body`}
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: reduceMotion ? 0 : 0.2 }}
                      className="overflow-hidden"
                    >
                      {/* `pl-7` = the icon (16px) plus the row gap (12px), so
                          the body starts under the TITLE and not under the
                          status glyph. */}
                      <div className="space-y-3 pb-4 pl-7">
                        <p className="text-sm text-themed-muted">{step.description}</p>
                        {step.id === "credits" && (
                          <p className="text-sm text-themed-muted">Boosted posts go out from real phones, with gradual account warm-up before posting. Your content and audience response still determine reach.</p>
                        )}

                        {/* ⛳ THE PLAYER IS BACK IN THE ROW. Owner, 2026-09-05:
                            *"cancel this course thing, revert it to the video
                            in the onbaridng"*, then *"revert the row"* against
                            a screenshot of the poster link. This SUPERSEDES the
                            2026-09-05 course-page ruling ("they click on the
                            video and it takes them to a page with course
                            videos"): the course page is gone and the video
                            plays where the creator sees it.

                            Still `CreatorStepVideo`, not a raw <video>. It
                            mints the play URL per request, which IS the
                            can't-watch-ahead gate (the payload deliberately
                            carries no url), and it banks `videoWatchedAt` so a
                            step that requires the watch can still finish. A
                            plain <video> would play and count for nothing. */}
                        <StepLessons step={step} onFinished={reload} />

                        {/* ── THE JOIN STEP'S ARGUMENT, IN ITS OWN ROW ──────
                            Owner, 2026-09-05, on a /roadmap screenshot: *"There
                            should be a 'Connect to Discord' button on the
                            Discord step. Why is it all the way at the bottom?"*

                            It used to render under the whole list, so the row
                            the creator was actually on offered a four-character
                            "Start" link and the thing to press was eight rows
                            away. The panel IS this step's action: it carries
                            the Connect CTA when the creator is not in, and the
                            channel status when they are.

                            `roadmap.discord` is absent on a fixture or a stale
                            client, and an absent gate must claim nothing — so
                            the plain Start link stays as the fallback and the
                            row is never left with no way forward. */}
                        {step.id === "discord" && roadmap.discord && (
                          <DiscordJoinValuePanel
                            gate={roadmap.discord}
                            channelUrl={roadmap.discordChannelUrl}
                            onRetry={reload}
                          />
                        )}

                        <div className="flex flex-wrap items-center gap-3">
                          {step.id === "credits" && roadmap.partnerCallBookingUrl && (
                            <a href={roadmap.partnerCallBookingUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-[var(--color-primary)] hover:opacity-80">
                              Book a call with Benson
                            </a>
                          )}
                          {state !== "done" && step.id !== "credits" && !(step.id === "discord" && roadmap.discord) && (
                            <StepActionLink
                              step={step}
                              roadmap={roadmap}
                              className="text-xs font-medium text-[var(--color-primary)] hover:opacity-80"
                            >
                              Start
                            </StepActionLink>
                          )}
                          {/* Self-completion is independent of videos and task activity. */}
                          {state !== "done" && step.canCheckOff === true && (
                            <Button
                              size="sm"
                              variant="secondary"
                              data-testid={`onboarding-step-check-${step.id}`}
                              disabled={step.canCheckOff !== true}
                              isLoading={checkingOff === step.id}
                              onClick={() => void markAsDone(step.id)}
                            >
                              Mark as completed
                            </Button>
                          )}
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </li>
            );
          })}
        </ul>
      )}

      {/* ⛔ NOTHING DISCORD-RELATED, AND NO "Continue:" LINE, BELOW THE LIST.
          Both used to sit here and both said what the open row already says.
          The panel moved INTO the Discord row (above). The "Continue: {next
          step}" link repeated the open row's own title one line under it, with
          the same destination its own Start link already carries — a second
          copy of the current step, not a way to reach it. */}
    </div>
  );
}

/**
 * THE STEP'S LESSONS AS POSTERS, LINKING TO WHERE THEY PLAY.
 *
 * Owner, 2026-09-05: *"I was thinking htey click on the video and it takes them
 * to a page with course videos for how to use ripple."*
 *
 * ⛔ THERE IS NO `<video>` HERE, AND THAT IS THE POINT RATHER THAN AN
 * OVERSIGHT. A muted, controls-less player would still be a player: it would
 * request the signed asset on mount for every open row, and it would give a
 * creator a second place to watch a lesson whose finish only counts in one.
 * The poster is a titled tile with a play glyph and the length.
 *
 * `media` is absent whenever the admin attached nothing, or resolution failed;
 * `videos` without `media` is a step whose lesson row has gone. Both render
 * nothing, exactly as the row did before any material existed.
 */
function StepLessons({
  step,
  onFinished,
}: {
  step: CreatorOnboardingStep;
  onFinished: () => void;
}) {
  const media = step.media ?? [];
  if (media.length === 0) return null;
  const videos = step.videos ?? [];
  return (
    <ul data-testid={`step-lessons-${step.id}`} className="space-y-3">
      {media.map((lesson) => {
        // A lesson with no entry in `videos` cannot be locked by an entry that
        // is not there — absent reads as open, the fail-open direction this
        // whole module uses.
        const video = videos.find((v) => v.lessonId === lesson.lessonId) ?? null;
        const creditsStepCanOpen =
          step.id === "credits" && step.canCheckOff === true;
        const locked =
          (stateOf(step) === "locked" && !creditsStepCanOpen) ||
          video?.locked === true;
        return (
          <li key={lesson.lessonId} data-testid={`step-lesson-${lesson.lessonId}`}>
            {locked ? (
              // A locked lesson never mounts the player, so its play URL is
              // never even requested. That is what keeps "can't watch ahead"
              // a SERVER rule rather than a UI one.
              <p
                data-testid={`step-lesson-locked-${lesson.lessonId}`}
                className="flex items-center gap-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5 text-sm text-themed-dim"
              >
                <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
                {video?.locked === true &&
                (stateOf(step) !== "locked" || creditsStepCanOpen)
                  ? "Finish the video above this one first."
                  : "Finish the steps above this one first."}
              </p>
            ) : (
              video && (
                <CreatorStepVideo
                  stepId={step.id}
                  video={video}
                  onFinished={onFinished}
                />
              )
            )}

            {/* The lesson's OTHER material — PDF, notes, links, library files.
                `showVideo={false}` always: the player above is the one whose
                finish is banked, and a second <video> of the same lesson beside
                it would be a watch that counts for nothing. */}
            {!locked && <CreatorStepMediaBlock media={lesson} showVideo={false} />}
          </li>
        );
      })}
    </ul>
  );
}
