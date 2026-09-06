"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import type { CreatorStepVideo as CreatorStepVideoInfo } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * THE GATING VIDEO ON ONE ROADMAP STEP.
 *
 * Owner, 2026-09-04: *"Make it mandatory for them to watch it. Don't make it so
 * it tracks how much of the video is watched. If it just reaches the end then
 * you can just complete the video."* and *"The video should be gated
 * sequentially to make sure that they can't watch ahead."*
 *
 * ═══ WHERE IT IS MOUNTED (owner, 2026-09-05) ════════════════════════════════
 * IN THE ROADMAP STEP ROW, which is where the creator already is. Verbatim:
 * *"cancel this course thing, revert it to the video in the onbaridng"*, then,
 * against a screenshot of the poster row: *"revert the row"*.
 *
 * ⛳ THAT SUPERSEDES THE SAME DAY'S EARLIER RULING (*"I was thinking htey click
 * on the video and it takes them to a page with course videos for how to use
 * ripple"*), which shipped /roadmap/course and turned the row into a list of
 * poster LINKS. That page is deleted. There is exactly ONE player per lesson
 * and it is `CreatorOnboardingRoadmapCard`'s `StepLessons`, mounted only for a
 * row the sequence has opened.
 *
 * ═══ WHY THE URL IS FETCHED HERE AND NOT READ OFF THE ROADMAP ═══════════════
 * `CreatorOnboardingStep.videos` deliberately carries NO url (see its
 * docblock). The playable link is minted per request by
 * `GET /api/creator/onboarding-roadmap/steps/[stepId]/video/play?lessonId=...`,
 * which refuses a LOCKED step — and a lesson whose predecessor on the same step
 * is unfinished — with a 403. That refusal IS the "can't watch ahead" rule, and
 * it only works because the payload never carries a link.
 *
 * This component is therefore mounted ONLY for a lesson the ROW has already
 * decided is playable. A locked one renders a padlock line instead, so the play
 * URL is never even requested for it.
 *
 * ═══ THE THREE CALLS, AND WHY THERE ARE THREE ═══════════════════════════════
 *  1. `play`     — the signed url plus the resume point and the high-water mark.
 *  2. `progress` — a playhead ping every {@link PING_EVERY_SEC} PLAYED seconds.
 *     The server clamps each one by elapsed wall clock (`allowedMaxPosition`),
 *     which is what makes "watched" mean watched rather than scrubbed.
 *  3. `finish`   — the explicit completion, sent once on `ended` AFTER a final
 *     ping. Without that final ping the banked mark is up to 15s short of the
 *     end and the server answers 409, so the order matters.
 *
 * The finish route stamps `CreatorOnboardingStepProgress.videoWatchedAt`, which
 * is what lets the step complete. `onFinished` then re-fetches the roadmap, so
 * the sequence (and the next row) comes from the server, never from here.
 */

/**
 * Ping cadence, in PLAYED seconds — not wall-clock seconds, because
 * `onTimeUpdate` only fires while the video is actually playing. `MemberCourseView`
 * uses the same interval against the same server gate.
 */
const PING_EVERY_SEC = 15;

/** How close to the end still counts as "resume from here" rather than "replay". */
const RESUME_TAIL_SEC = 2;

interface PlayPayload {
  url: string;
  durationSec: number | null;
  lastPositionSec: number;
  maxPositionSec: number;
  finished: boolean;
  required: boolean;
}

/**
 * `?lessonId=` on every call. A step can carry more than one lesson since
 * 2026-09-05 (owner: *"you can have both videos here"*), so "the step's video"
 * is no longer a thing a route can guess.
 */
const withLesson = (lessonId: string) => `?lessonId=${encodeURIComponent(lessonId)}`;

export function CreatorStepVideo({
  stepId,
  video,
  onFinished,
}: {
  stepId: string;
  video: CreatorStepVideoInfo;
  /** Called once the server has accepted the finish. Re-fetches the roadmap. */
  onFinished: () => void;
}) {
  const lessonId = video.lessonId;
  const [play, setPlay] = useState<PlayPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Seeded from the roadmap so a step whose video was already watched renders
  // the finished state on the first paint, with no round trip.
  const [finished, setFinished] = useState(video.watchedAt !== null);
  const [finishError, setFinishError] = useState<string | null>(null);

  const lastSent = useRef(0);
  const resumed = useRef(false);
  const finishing = useRef(false);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(
          `/api/creator/onboarding-roadmap/steps/${encodeURIComponent(stepId)}/video/play` +
            withLesson(lessonId),
        );
        const body = (await res.json().catch(() => null)) as
          | (PlayPayload & { error?: string })
          | null;
        if (!live) return;
        if (!res.ok || !body?.url) {
          setLoadError(body?.error ?? "This video could not be loaded.");
          return;
        }
        setPlay(body);
        lastSent.current = body.lastPositionSec;
        if (body.finished) setFinished(true);
      } catch {
        if (live) setLoadError("This video could not be loaded.");
      }
    })();
    return () => {
      live = false;
    };
  }, [stepId, lessonId]);

  const ping = useCallback(
    async (positionSec: number) => {
      try {
        await fetch(
          `/api/creator/onboarding-roadmap/steps/${encodeURIComponent(stepId)}/video/progress`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              positionSec: Math.max(0, Math.floor(positionSec)),
              lessonId,
            }),
          },
        );
      } catch {
        // A dropped ping is not an error the creator can act on — the next one
        // carries the same playhead. Only `finish` reports failure.
      }
    },
    [stepId, lessonId],
  );

  const handleEnded = useCallback(
    async (endedAt: number) => {
      if (finishing.current || finished) return;
      finishing.current = true;
      // The final ping FIRST: the mark the finish gate reads is the one the
      // last accepted ping banked, and that is up to PING_EVERY_SEC short.
      await ping(endedAt);
      try {
        const res = await fetch(
          `/api/creator/onboarding-roadmap/steps/${encodeURIComponent(stepId)}/video/finish`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lessonId }),
          },
        );
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        if (res.ok) {
          setFinished(true);
          setFinishError(null);
          onFinished();
        } else {
          setFinishError(body?.error ?? "Watch to the end of the video first.");
        }
      } catch {
        setFinishError("We could not save that. Play the last part again.");
      } finally {
        finishing.current = false;
      }
    },
    [finished, lessonId, onFinished, ping, stepId],
  );

  if (loadError) {
    return (
      <p data-testid={`step-video-error-${lessonId}`} className="text-sm text-themed-muted">
        {loadError}
      </p>
    );
  }

  if (!play) {
    return (
      <div
        data-testid={`step-video-loading-${lessonId}`}
        className="flex aspect-video w-full items-center justify-center border border-[var(--hairline)] bg-[var(--surface)]"
      >
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={32} />
      </div>
    );
  }

  return (
    <div data-testid={`step-video-${lessonId}`}>
      <video
        src={play.url}
        controls
        playsInline
        preload="metadata"
        data-testid={`step-video-player-${lessonId}`}
        className="aspect-video w-full bg-[var(--surface)]"
        onLoadedMetadata={(e) => {
          if (resumed.current) return;
          resumed.current = true;
          const el = e.currentTarget;
          const duration = Number.isFinite(el.duration) ? el.duration : null;
          const resumeAt = play.lastPositionSec;
          if (resumeAt > 0 && (duration === null || resumeAt < duration - RESUME_TAIL_SEC)) {
            el.currentTime = resumeAt;
            lastSent.current = resumeAt;
          }
        }}
        onTimeUpdate={(e) => {
          const t = Math.floor(e.currentTarget.currentTime);
          if (t - lastSent.current < PING_EVERY_SEC) return;
          lastSent.current = t;
          void ping(t);
        }}
        onEnded={(e) => {
          void handleEnded(e.currentTarget.currentTime || e.currentTarget.duration || 0);
        }}
      />

      {finished ? (
        <p
          data-testid={`step-video-watched-${lessonId}`}
          className="mt-2 flex items-center gap-1.5 text-sm text-[var(--color-success)]"
        >
          <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Video watched
        </p>
      ) : (
        video.required && (
          <p
            data-testid={`step-video-gate-${lessonId}`}
            className="mt-2 text-sm text-themed-muted"
          >
            {finishError ?? "Watch to the end to continue"}
          </p>
        )
      )}
    </div>
  );
}
