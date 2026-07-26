"use client";

/**
 * Member-facing course view (Whop-style): a prominent main pane beside a
 * clean lesson list where every row shows a first-frame thumbnail on the LEFT
 * and text on the RIGHT (title + excerpt + format/duration + a finished
 * checkmark).
 *
 * MULTI-FORMAT (owner 2026-07-24): a lesson may carry ANY combination of
 * video, PDF, and text. The main pane renders every format the lesson has,
 * all together (video, then PDF, then text — see LessonPlayer), never a
 * switcher.
 *
 * EXPLICIT COMPLETION (owner 2026-07-24): nothing auto-completes from watch
 * progress any more. The member must press Finish; the button is gated on the
 * server-computed `canFinish` (D2: a video, if present at all, must reach its
 * end — a PDF/text-only lesson is finishable immediately). `POST .../finish`
 * enforces the same rule server-side, so the UI never reimplements the gate.
 *
 * Backed by /api/community/member/course, /api/community/courses/lessons/[id]/
 * play (video and/or pdf, each signed independently), /progress (playhead
 * pings), and /finish (the explicit completion action).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2, PlayCircle, CheckCircle2, FileText, FileType2, VideoOff, LinkIcon } from "lucide-react";

interface Resource {
  label: string;
  url: string;
}
interface Lesson {
  id: string;
  title: string;
  description: string | null;
  textContent: string | null;
  durationSec: number | null;
  resources: Resource[] | null;
  sortOrder: number;
  hasVideo: boolean;
  hasPdf: boolean;
  hasText: boolean;
  videoUrl: string | null;
  pdfUrl: string | null;
  finished: boolean;
  canFinish: boolean;
  lastPositionSec: number;
  maxPositionSec: number;
}
interface Module {
  id: string;
  title: string;
  summary: string | null;
  lessons: Lesson[];
}
interface Course {
  id: string;
  title: string;
  summary: string | null;
  modules: Module[];
}

/** mm:ss (or h:mm:ss) from a duration in seconds. */
function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(r).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Normalize the lesson.resources JSON into a typed, safe array. */
function toResources(value: Lesson["resources"]): Resource[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (r): r is Resource =>
      !!r && typeof r === "object" && typeof r.label === "string" && typeof r.url === "string",
  );
}

export function MemberCourseView({ communityId }: { communityId: string }) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Deep-link target from the roadmap: `?lesson=<id>` pre-selects that lesson.
  const focusLessonId = useSearchParams().get("lesson");

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`/api/community/member/course?communityId=${communityId}`);
        if (res.ok) setCourses((await res.json()).courses ?? []);
      } finally {
        setLoading(false);
      }
    })();
  }, [communityId]);

  // Flatten for lookup + auto-selecting the first lesson once loaded.
  const allLessons = useMemo(
    () => courses.flatMap((c) => c.modules.flatMap((m) => m.lessons)),
    [courses],
  );
  useEffect(() => {
    if (!activeId && allLessons.length > 0) setActiveId(allLessons[0].id);
  }, [activeId, allLessons]);
  // Honor the `?lesson=` deep-link once lessons load (and if it changes). Wins
  // over the first-lesson default; falls through silently if the id is unknown.
  useEffect(() => {
    if (focusLessonId && allLessons.some((l) => l.id === focusLessonId)) {
      setActiveId(focusLessonId);
    }
  }, [focusLessonId, allLessons]);

  const active = allLessons.find((l) => l.id === activeId) ?? null;

  if (loading) {
    return (
      <div className="flex min-h-[30vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
      </div>
    );
  }
  if (courses.length === 0 || allLessons.length === 0) {
    return <p className="text-sm text-themed-muted">No course content yet.</p>;
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      {/* Main pane */}
      <div className="min-w-0">
        {active ? (
          <LessonPlayer key={active.id} lesson={active} />
        ) : (
          <div className="flex min-h-[240px] items-center justify-center rounded-2xl surface-card text-sm text-themed-muted">
            Pick a lesson to start →
          </div>
        )}
      </div>

      {/* Lesson list.
          `min-w-0` is load-bearing and PRE-EXISTING (not part of this feature):
          without it the aside's min-content — driven by the nowrap/truncate
          lesson title in LessonRow — sizes the grid track, so at 390px the
          column resolves wider than the viewport and ~16px of every card paints
          off-screen with no way to scroll to it. */}
      <aside className="min-w-0 space-y-6">
        {courses.map((course) => (
          <div key={course.id}>
            <h3 className="mb-1 text-sm font-semibold text-themed">{course.title}</h3>
            {course.summary && (
              <p className="mb-3 text-xs text-themed-dim">{course.summary}</p>
            )}
            {course.modules.length === 0 && (
              <p className="text-xs text-themed-dim">No sections yet.</p>
            )}
            <div className="space-y-4">
              {course.modules.map((m) => (
                <div key={m.id}>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-themed-dim">
                    {m.title}
                  </p>
                  {m.lessons.length === 0 ? (
                    <p className="px-1 text-xs text-themed-dim">No lessons yet.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {m.lessons.map((l) => (
                        <li key={l.id}>
                          <LessonRow
                            lesson={l}
                            active={active?.id === l.id}
                            onSelect={() => setActiveId(l.id)}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </aside>
    </div>
  );
}

/** One lesson row: thumbnail left, text right, checkmark when watched. */
function LessonRow({
  lesson,
  active,
  onSelect,
}: {
  lesson: Lesson;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      onClick={onSelect}
      className={`flex w-full items-start gap-3 rounded-xl p-2 text-left transition ${
        active
          ? "surface-secondary ring-1 ring-[var(--color-primary)]/50"
          : "hover:surface-secondary"
      }`}
    >
      <LessonThumb lesson={lesson} />
      <div className="min-w-0 flex-1 py-0.5">
        <div className="flex items-start gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-themed">
            {lesson.title}
          </span>
          {lesson.finished && (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
          )}
        </div>
        {lesson.description && (
          <p className="mt-0.5 line-clamp-2 text-xs text-themed-muted">{lesson.description}</p>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-themed-dim">
          {lesson.hasVideo && (
            <span className="inline-flex items-center gap-1">
              <PlayCircle className="h-3 w-3" />
              {lesson.durationSec ? formatDuration(lesson.durationSec) : "Video"}
            </span>
          )}
          {lesson.hasPdf && (
            <span className="inline-flex items-center gap-1">
              <FileType2 className="h-3 w-3" />
              PDF
            </span>
          )}
          {lesson.hasText && (
            <span className="inline-flex items-center gap-1">
              <FileText className="h-3 w-3" />
              Text
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

/** Row thumbnail: muted first-frame preview for video, icon tile otherwise. */
function LessonThumb({ lesson }: { lesson: Lesson }) {
  const base =
    "relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg surface-secondary";
  if (lesson.hasVideo && lesson.videoUrl) {
    return (
      <div className={base}>
        {/* Metadata-only preload, no autoplay — just the first frame. */}
        <video
          src={`${lesson.videoUrl}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          tabIndex={-1}
          className="h-full w-full object-cover"
        />
        <div className="absolute inset-0 flex items-center justify-center bg-black/25">
          <PlayCircle className="h-6 w-6 text-white/90 drop-shadow" />
        </div>
      </div>
    );
  }
  return (
    <div className={`${base} flex items-center justify-center`}>
      {lesson.hasVideo ? (
        <PlayCircle className="h-6 w-6 text-themed-dim" />
      ) : lesson.hasPdf ? (
        <FileType2 className="h-6 w-6 text-themed-dim" />
      ) : (
        <FileText className="h-6 w-6 text-themed-dim" />
      )}
    </div>
  );
}

type MediaState = "idle" | "loading" | "ready" | "error";

/**
 * The main pane for the active lesson. Renders EVERY format the lesson has —
 * video, then PDF, then text — together, never a switcher:
 *   1. Video first — it's the primary "watch" surface and what the D2 finish
 *      gate measures.
 *   2. PDF next — supplementary reference material, inline + open-in-tab.
 *   3. Text last — the written lesson body.
 * then any resource links, then the Finish affordance.
 */
function LessonPlayer({ lesson }: { lesson: Lesson }) {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoState, setVideoState] = useState<MediaState>(lesson.hasVideo ? "loading" : "idle");
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfState, setPdfState] = useState<MediaState>(lesson.hasPdf ? "loading" : "idle");

  // Explicit-completion state (D3: nothing auto-completes it but a Finish
  // click). `canFinish` starts from the server-computed value in the payload
  // and is re-read from every /progress response as playback proceeds — the
  // UI never reimplements the D2 gate itself.
  const [canFinish, setCanFinish] = useState(lesson.canFinish);
  const [finished, setFinished] = useState(lesson.finished);
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  const lastSent = useRef(lesson.lastPositionSec);
  // Has the FIRST ping of this playback gone out yet? See onTimeUpdate — that
  // first one is an ANCHOR and is deliberately NOT throttled.
  const anchored = useRef(false);
  // The Finish affordance sits in a sticky footer INSIDE the lesson card, so on
  // a long lesson (video + PDF + text can run ~2000px) it stays reachable from
  // wherever the member actually is — the owner's rule is that a button
  // *appears* when the video ends, and a control two viewport-heights below the
  // player does not read as appearing at all.
  //
  // There is exactly ONE Finish control. It is never duplicated: a second
  // button near the player plus one at the bottom would be two submit paths
  // into a non-idempotent completion, which is how double-submits happen.
  const finishRef = useRef<HTMLButtonElement | null>(null);
  const wasFinishable = useRef(lesson.canFinish);
  const finishInFlight = useRef(false);
  const resources = useMemo(() => toResources(lesson.resources), [lesson.resources]);

  // Each stored asset gets its OWN short-lived signed URL, fetched
  // independently — a lesson can hold a video AND a PDF at once, so "the
  // lesson's asset" is no longer a single /play call.
  useEffect(() => {
    let cancelled = false;

    if (lesson.hasVideo) {
      setVideoState("loading");
      void (async () => {
        try {
          const res = await fetch(
            `/api/community/courses/lessons/${lesson.id}/play?asset=video`,
          );
          const data = res.ok ? await res.json() : null;
          if (cancelled) return;
          if (data?.url) {
            setVideoUrl(data.url);
            setVideoState("ready");
          } else {
            setVideoState("error");
          }
        } catch {
          if (!cancelled) setVideoState("error");
        }
      })();
    }

    if (lesson.hasPdf) {
      setPdfState("loading");
      void (async () => {
        try {
          const res = await fetch(`/api/community/courses/lessons/${lesson.id}/play?asset=pdf`);
          const data = res.ok ? await res.json() : null;
          if (cancelled) return;
          if (data?.url) {
            setPdfUrl(data.url);
            setPdfState("ready");
          } else {
            setPdfState("error");
          }
        } catch {
          if (!cancelled) setPdfState("error");
        }
      })();
    }

    return () => {
      cancelled = true;
    };
  }, [lesson.id, lesson.hasVideo, lesson.hasPdf]);

  // Playhead pings — best-effort, throttled by the caller. Re-reads
  // canFinish/finished off the response instead of guessing client-side.
  const reportProgress = useCallback(
    async (positionSec: number) => {
      try {
        const res = await fetch(`/api/community/courses/lessons/${lesson.id}/progress`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ positionSec: Math.floor(positionSec) }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (typeof data.canFinish === "boolean") setCanFinish(data.canFinish);
        if (typeof data.finished === "boolean") setFinished(data.finished);
      } catch {
        /* best-effort — a dropped ping just means resume/gate state lags */
      }
    },
    [lesson.id],
  );

  async function finish() {
    // Single guarded submit path. `disabled={finishing}` covers the ordinary
    // case, but React state updates are async — two clicks dispatched before
    // the re-render would both pass that check. This ref flips synchronously,
    // so completion (which enqueues roadmap recomputation and emails) can only
    // ever be POSTed once per attempt.
    if (finishInFlight.current) return;
    finishInFlight.current = true;
    setFinishing(true);
    setFinishError(null);
    try {
      const res = await fetch(`/api/community/courses/lessons/${lesson.id}/finish`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setFinished(true);
      } else if (res.status === 409 && data?.code === "video_not_finished") {
        // Race: the client thought canFinish was true but the server's
        // high-water mark disagrees. Re-hide the button instead of leaving it
        // in a broken "clicked but nothing happened" state.
        setCanFinish(false);
        setFinishError("Keep watching to the end of the video, then hit Finish again.");
      } else {
        setFinishError(data?.error ?? "Couldn't mark this lesson finished — try again.");
      }
    } catch {
      setFinishError("Couldn't mark this lesson finished — try again.");
    } finally {
      finishInFlight.current = false;
      setFinishing(false);
    }
  }

  // Move focus to Finish on the false→true edge so the unlock is perceptible
  // (and operable) without hunting for it. Only on the EDGE — refocusing on
  // every render would trap the caret while the member reads the lesson.
  useEffect(() => {
    if (canFinish && !wasFinishable.current && !finished) {
      finishRef.current?.focus();
    }
    wasFinishable.current = canFinish;
  }, [canFinish, finished]);

  return (
    <div className="rounded-2xl surface-card p-4 sm:p-6">
      {/* 1. Video — the primary watch surface; what the finish gate measures. */}
      {lesson.hasVideo && (
        <div className="mb-4">
          {videoState === "ready" && videoUrl ? (
            <video
              src={videoUrl}
              controls
              autoPlay
              className="aspect-video w-full rounded-xl bg-black"
              onLoadedMetadata={(e) => {
                if (lesson.lastPositionSec > 0) {
                  e.currentTarget.currentTime = lesson.lastPositionSec;
                }
              }}
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                // ANCHOR PING — the first one goes out as soon as playback
                // starts, NOT 15 seconds in. This is load-bearing, not a nicety.
                //
                // The server's wall-clock allowance (allowedMaxPosition) only
                // begins accruing from the FIRST ping it has stored, and that
                // first ping is clamped to INITIAL_MAX_POSITION_SEC (10s)
                // because EMPTY_LESSON_PROGRESS has `updatedAt: null` — there is
                // no earlier timestamp to measure elapsed time against.
                // Withholding the first ping until playhead 15 therefore threw
                // away 5 seconds of genuinely-watched time permanently, and the
                // mark only recovers 1.5s of that per further second of 1x
                // playback (the 2.5x rate cap minus the 1x it is spending). On a
                // video short enough to end before the deficit clears,
                // `maxPositionSec` never reaches
                // `durationSec - VIDEO_END_TOLERANCE_SEC` and Finish NEVER
                // unlocks: a lesson of roughly 13-18 seconds was unfinishable on
                // a first watch, however honestly it was watched. Pinging
                // immediately starts the server's clock at the same moment the
                // member's does. See the ping-schedule suite in
                // app/api/community/courses/lessons/[id]/__tests__/finish-gate-bypass.test.ts.
                if (!anchored.current) {
                  // Wait for the resume seek (onLoadedMetadata) to land first,
                  // so the anchor can never rewrite the resume point back to 0.
                  if (v.currentTime + 0.5 < lesson.lastPositionSec) return;
                  anchored.current = true;
                  lastSent.current = v.currentTime;
                  void reportProgress(v.currentTime);
                  return;
                }
                // Thereafter, throttle progress pings to ~every 15s.
                if (v.currentTime - lastSent.current >= 15) {
                  lastSent.current = v.currentTime;
                  void reportProgress(v.currentTime);
                }
              }}
              onEnded={(e) => void reportProgress(e.currentTarget.duration)}
            />
          ) : videoState === "error" ? (
            <div className="flex aspect-video flex-col items-center justify-center gap-2 rounded-xl surface-secondary text-themed-muted">
              <VideoOff className="h-7 w-7 text-themed-dim" />
              <p className="text-sm">Video unavailable</p>
              <p className="text-xs text-themed-dim">
                It may still be processing — try again in a moment.
              </p>
            </div>
          ) : (
            <div className="flex aspect-video items-center justify-center rounded-xl surface-secondary">
              <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
            </div>
          )}
        </div>
      )}

      <div className="flex items-start justify-between gap-3">
        <h2 className="text-xl font-semibold text-themed">{lesson.title}</h2>
        {finished && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-500">
            <CheckCircle2 className="h-4 w-4" /> Completed
          </span>
        )}
      </div>

      {lesson.description && (
        <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-themed-muted">
          {lesson.description}
        </p>
      )}

      {/* 2. PDF — supplementary reference material, inline + open-in-tab. */}
      {lesson.hasPdf && (
        <div className="mt-4">
          {pdfState === "ready" && pdfUrl ? (
            <>
              {/* Below `sm` an embedded PDF viewer is unreadable — the page is
                  narrower than a single rendered page, so the embed becomes
                  dead space with the real affordance buried under it. Lead with
                  the open-in-new-tab action instead, and skip the embed. */}
              <a
                href={pdfUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-3 rounded-xl border border-themed surface-secondary px-4 py-3 sm:hidden"
              >
                <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-themed">
                  <FileType2 className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
                  <span className="truncate">Open PDF</span>
                </span>
                <span className="shrink-0 text-xs text-themed-muted">New tab ↗</span>
              </a>
              {/* Desktop: inline preview at a bounded height. 70vh was ~630px of
                  viewer for what is usually a one-page handout, pushing the rest
                  of the lesson (and the Finish action) far below the fold. */}
              <div className="hidden sm:block">
                <iframe
                  src={pdfUrl}
                  title={lesson.title}
                  className="h-[420px] w-full rounded-xl border border-themed bg-white lg:h-[520px]"
                />
                <a
                  href={pdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1.5 text-sm text-[var(--color-primary)] hover:underline"
                >
                  <FileType2 className="h-3.5 w-3.5 shrink-0" />
                  Open PDF in a new tab
                </a>
              </div>
            </>
          ) : pdfState === "error" ? (
            <p className="text-sm text-themed-muted">
              This PDF is unavailable — it may still be processing.
            </p>
          ) : (
            <div className="flex h-32 items-center justify-center rounded-xl surface-secondary">
              <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
            </div>
          )}
        </div>
      )}

      {/* 3. Text — the written lesson body, alongside any video/PDF above. */}
      {lesson.hasText && lesson.textContent && (
        <div className="mt-4 whitespace-pre-line text-sm leading-relaxed text-themed">
          {lesson.textContent}
        </div>
      )}

      {!lesson.hasVideo && !lesson.hasPdf && !lesson.hasText && (
        <p className="mt-3 text-sm text-themed-muted">This lesson has no content yet.</p>
      )}

      {resources.length > 0 && (
        <div className="mt-5 border-t border-themed pt-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-themed-dim">
            Resources
          </p>
          <ul className="space-y-1.5">
            {resources.map((r, i) => (
              <li key={`${r.url}-${i}`}>
                <a
                  href={r.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm text-[var(--color-primary)] hover:underline"
                >
                  <LinkIcon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{r.label}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Finish — ABSENT until canFinish is true (D2: gated on the video
          reaching its end whenever the lesson has one at all; a PDF/text-only
          lesson is finishable immediately). Reads the server's canFinish;
          never reimplements the gate client-side.

          Sticky so the unlock is perceptible from where the member is standing
          when the video ends, rather than ~2000px below it. `aria-live` makes
          the same transition perceptible to a screen reader, and the button is
          focused on the false→true edge (see the effect above). */}
      {!finished && (
        <div className="sticky bottom-0 z-10 -mx-4 -mb-4 mt-5 rounded-none border-x-0 border-b-0 border-t border-themed surface-card px-4 py-3 sm:-mx-6 sm:-mb-6 sm:px-6">
          <div role="status" aria-live="polite">
            {canFinish ? (
              <button
                ref={finishRef}
                onClick={() => void finish()}
                disabled={finishing}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] hover:opacity-90 disabled:opacity-60"
              >
                {finishing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                {finishing ? "Finishing…" : "Finish"}
              </button>
            ) : (
              <p className="text-xs text-themed-muted">
                Watch to the end of the video to unlock Finish.
              </p>
            )}
          </div>
          {finishError && (
            <p role="alert" className="mt-2 text-xs text-red-500">
              {finishError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
