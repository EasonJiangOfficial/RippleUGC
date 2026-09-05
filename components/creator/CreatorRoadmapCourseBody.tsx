"use client";

import Link from "next/link";
import { ArrowLeft, GraduationCap, Check, Lock } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { CreatorStepMediaBlock } from "./CreatorStepMediaBlock";
import { CreatorStepVideo } from "./CreatorStepVideo";
import { useCreatorOnboardingRoadmap } from "./useCreatorOnboardingRoadmap";
import {
  CREATOR_ROADMAP_PATH,
  formatLessonDuration,
  type CreatorOnboardingRoadmap,
  type CreatorOnboardingStep,
} from "@/lib/creator/onboarding-roadmap-shared";

/**
 * "HOW TO USE RIPPLE" — every roadmap lesson, in roadmap order, grouped by step.
 *
 * Owner, 2026-09-05: *"I was thinking htey click on the video and it takes them
 * to a page with course videos for how to use ripple."*
 *
 * ═══ ONE SET OF SEQUENCE RULES, READ FROM THE SERVER ════════════════════════
 * Nothing here decides what may be played. The roadmap payload already carries
 * the answer twice over, and this page only renders it:
 *
 *  · a LOCKED step's lessons come back with `videoUrl: null` — the payload
 *    never signs them (`resolveCreatorStepMedia`), so there is no URL to
 *    replay even with the DOM open;
 *  · a lesson whose PREDECESSOR on the same step is unfinished carries
 *    `locked: true` (`CreatorStepVideo.locked`), which is the *"the second
 *    unlocks when the first is finished"* half of the same ruling;
 *  · and both are re-asked server-side by the play / progress / finish routes,
 *    which 403 either way.
 *
 * So a padlock here is a RENDERING of a refusal, never the refusal itself.
 *
 * ═══ WHY IT DOES NOT USE THE COMMUNITY COURSE ROUTES ════════════════════════
 * The material IS a `Lesson` in the platform org's own course, and every
 * community playback route sits behind `requireCommunityMember`. A creator is
 * NOT a member of that org, so all of them 404 for every creator alive. This
 * page reads the CREATOR-scoped loader and plays through the creator video
 * routes — see `lib/creator/onboarding-step-video.ts` for the full "second
 * door, same mechanism" note.
 *
 * ═══ NEVER LOCKED AS A PAGE ════════════════════════════════════════════════
 * `CREATOR_ROADMAP_COURSE_PATH` is in `CREATOR_UNGATEABLE_PATHS`, so no admin
 * nav rule can padlock the page the checklist sends creators to. The lessons
 * inside it carry the sequence; the door does not.
 */
export function CreatorRoadmapCourseBody({
  roadmap: initialRoadmap,
}: {
  roadmap: CreatorOnboardingRoadmap;
}) {
  // Seeded from the server render, then re-fetched whenever a lesson finishes —
  // so the padlock on the NEXT lesson lifts without a reload, and it lifts
  // because the server said so rather than because this component guessed.
  const { roadmap, reload } = useCreatorOnboardingRoadmap(initialRoadmap);
  const current = roadmap ?? initialRoadmap;

  // Groups are the roadmap's own display order, minus the steps that do not
  // apply to this creator at all (`skipped`: no Discord on this deployment,
  // editing on LITE). A step with no material is still a group — an empty one
  // reads as "nothing to watch here yet", which is true, and dropping it would
  // renumber the course every time an admin attaches a video.
  const groups = current.steps.filter((s) => !s.skipped);

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <PageHeader
        className="mb-8"
        icon={GraduationCap}
        title="How to use Ripple"
        description="Every onboarding video, in the order you work through them."
      />

      <p className="mb-8">
        <Link
          href={CREATOR_ROADMAP_PATH}
          className="inline-flex items-center gap-1.5 text-control text-[var(--color-primary)] hover:opacity-80"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to onboarding
        </Link>
      </p>

      <div className="space-y-8">
        {groups.map((step, index) => (
          <StepGroup key={step.id} step={step} index={index} onFinished={reload} />
        ))}
      </div>
    </div>
  );
}

function StepGroup({
  step,
  index,
  onFinished,
}: {
  step: CreatorOnboardingStep;
  index: number;
  onFinished: () => void;
}) {
  // Absent reads as `current`, the fail-open direction the whole roadmap module
  // uses: a padlock that appears because a fixture said nothing is the failure
  // `navLockStep` already fails open to avoid.
  const stepLocked = (step.state ?? "current") === "locked";
  const media = step.media ?? [];
  const videos = step.videos ?? [];

  return (
    <section
      // ⛳ THE ANCHOR THE ROADMAP ROW LINKS TO (`creatorRoadmapCourseHref`).
      // `scroll-mt` clears the app shell's 56px pinned header, which would
      // otherwise put the group's own title behind it on arrival.
      id={step.id}
      data-testid={`course-step-${step.id}`}
      data-state={step.state ?? "current"}
      className="scroll-mt-20"
    >
      {/* ⛳ WRAPS, NEVER TRUNCATES, AND IT IS THE 390px CAPTURE THAT SETTLED IT.
          As a `truncate text-heading-3` row this read "How boosted vers…" on a
          phone — a step the owner renamed precisely so a creator could tell
          what it covers before pressing play. `items-start` keeps the number
          and the badge on the FIRST line of a title that now runs to two. */}
      <header className="mb-3 flex items-start gap-2">
        <span className="mt-[3px] font-mono text-micro uppercase tabular-nums text-themed-dim">
          {String(index + 1).padStart(2, "0")}
        </span>
        {/* `text-body-lg` (20/590), not `text-heading-3` (24/400): a group title
            inside a page must sit visibly BELOW the page's own title, and at
            390px a 24px line took the whole row on its own. */}
        <h2 className="min-w-0 flex-1 text-body-lg text-themed">{step.title}</h2>
        {stepLocked ? (
          <span className="mt-1 inline-flex shrink-0 items-center gap-1.5 font-mono text-micro uppercase text-themed-dim">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            Locked
          </span>
        ) : (
          step.state === "done" && (
            <span className="mt-1 inline-flex shrink-0 items-center gap-1.5 font-mono text-micro uppercase text-[var(--color-success)]">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              Done
            </span>
          )
        )}
      </header>

      <p className="mb-4 text-sm text-themed-muted">{step.description}</p>

      {media.length === 0 ? (
        <p
          data-testid={`course-step-empty-${step.id}`}
          className="border border-[var(--hairline)] bg-[var(--surface)] px-3 py-2.5 text-sm text-themed-dim"
        >
          {/* ⛳ THE PROMISE IS KEYED ON WHETHER THERE IS ANYTHING TO PROMISE,
              not on the padlock. Read from `stepLocked` alone this told the
              creator to finish six steps to reach a step that by ruling 3 has
              NO video and never will (`accounts` — its own live predicate
              completes it). A locked step WITH lessons still comes back with
              their titles (`resolveCreatorStepMedia` resolves, and only
              declines to sign), so an empty `media` on a locked step means the
              step is empty, not hidden. */}
          {stepLocked && videos.length > 0
            ? "Finish the steps above to see what is here."
            : "No video on this step."}
        </p>
      ) : (
        <ul className="space-y-4">
          {media.map((lesson) => {
            const video = videos.find((v) => v.lessonId === lesson.lessonId) ?? null;
            const locked = stepLocked || video?.locked === true;
            return (
              <li
                key={lesson.lessonId}
                data-testid={`course-lesson-${lesson.lessonId}`}
                data-locked={locked ? "true" : undefined}
                className="border border-[var(--hairline)] bg-[var(--surface)] p-4"
              >
                {/* Same rule as the group title: WRAP. "Boosted vs normal
                    posting, and U…" was the 390px reading. */}
                <p className="mb-3 flex items-start gap-3">
                  <span className="min-w-0 flex-1 text-sm font-medium text-themed">
                    {lesson.title}
                  </span>
                  {lesson.durationSec !== null && (
                    <span className="mt-0.5 shrink-0 font-mono text-micro tabular-nums text-themed-dim">
                      {formatLessonDuration(lesson.durationSec)}
                    </span>
                  )}
                </p>

                {locked ? (
                  // ⛔ NO PLAYER, AND NO PLAY REQUEST. `CreatorStepVideo` is
                  // what asks for the signed URL, so not mounting it is the
                  // client half of "can't watch ahead". The server half is the
                  // 403 in the play route, which does not trust this one.
                  <p
                    data-testid={`course-lesson-locked-${lesson.lessonId}`}
                    className="flex items-center gap-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5 text-sm text-themed-dim"
                  >
                    <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {video?.locked === true && !stepLocked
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

                {/* The lesson's OTHER material — PDF, notes, links, library
                    files. `showVideo={false}` always: the player above is the
                    one whose finish is banked, and a second `<video>` of the
                    same lesson beside it would be a watch that counts for
                    nothing. A locked lesson shows none of it. */}
                {!locked && <CreatorStepMediaBlock media={lesson} showVideo={false} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
