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
 * FINISH MOVED UP (owner 2026-07-26): the Finish control now lives beside the
 * lesson title (`LessonFinishButton`, right under the video), not in a sticky
 * bottom footer, and is ALWAYS rendered while the lesson isn't finished —
 * grayed out (`aria-disabled`, NOT the native `disabled` attribute, which
 * would also suppress hover/focus and silently kill the tooltip) with a
 * hover/focus tooltip when `canFinish` is false, active when true. The
 * gate-reason and write-failure recovery copy (`LessonFinishStatus`) moved up
 * alongside it, immediately below the title row, so a member never has to
 * scroll past PDF/text/resources to find out why the button beside the title
 * won't respond, or to reach the "Try again" recourse.
 *
 * Backed by /api/community/member/course, /api/community/courses/lessons/[id]/
 * play (video and/or pdf, each signed independently), /progress (playhead
 * pings), and /finish (the explicit completion action).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import { useSearchParams } from "next/navigation";
import { PlayCircle, CheckCircle2, FileText, FileType2, VideoOff, LinkIcon } from "lucide-react";
import type { CourseKind } from "@/lib/community/course-kind";
import { OrgResourceAttachmentList } from "@/components/community/OrgResourceAttachmentList";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

interface Resource {
  label: string;
  url: string;
}
interface OrgResourceAttachment {
  id: string;
  kind: "IMAGE" | "PDF" | "VIDEO" | "LINK";
  title: string;
  url: string | null;
  downloadUrl: string | null;
}
interface Lesson {
  id: string;
  title: string;
  description: string | null;
  textContent: string | null;
  durationSec: number | null;
  resources: Resource[] | null;
  orgResources?: OrgResourceAttachment[];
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

export function MemberCourseView({
  communityId,
  kind = "COURSE",
}: {
  communityId: string;
  kind?: CourseKind;
}) {
  const isRecordedCalls = kind === "RECORDED_CALLS";
  /**
   * ⚠️ THE COMMUNITY AND BRAND MOUNTS OF THIS VIEW SIT OUTSIDE
   * `EditorLocaleProvider`, where `useEditorT` returns the English translator,
   * so only /editor/course changes language. RECORDED_CALLS is a community-only
   * kind and keeps its English literals for the same reason.
   */
  const t = useEditorT("workspace");
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Deep-link target from the roadmap: `?lesson=<id>` pre-selects that lesson.
  const focusLessonId = useSearchParams().get("lesson");
  const memberUrl = isRecordedCalls
    ? `/api/community/member/recorded-calls?communityId=${communityId}`
    : `/api/community/member/course?communityId=${communityId}`;

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(memberUrl);
        if (res.ok) setCourses((await res.json()).courses ?? []);
      } finally {
        setLoading(false);
      }
    })();
  }, [memberUrl]);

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
        <RippleLoader
          variant="inline"
          color="current"
          size={24}
          className="text-themed-dim"
          label={isRecordedCalls ? "Loading group calls" : t("course.loading")}
        />
      </div>
    );
  }
  if (courses.length === 0 || allLessons.length === 0) {
    return (
      <p className="text-sm text-themed-muted">
        {isRecordedCalls ? "No group calls yet." : t("course.empty")}
      </p>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      {/* Main pane */}
      <div className="min-w-0">
        {active ? (
          <LessonPlayer key={active.id} lesson={active} />
        ) : (
          <div className="flex min-h-[240px] items-center justify-center border border-[var(--hairline)] bg-[var(--surface)] text-body-sm text-themed-muted">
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
            <h3 className="mb-1 text-heading-3 text-themed">{course.title}</h3>
            {course.summary && (
              <p className="mb-3 text-xs text-themed-dim">{course.summary}</p>
            )}
            {course.modules.length === 0 && (
              <p className="text-xs text-themed-dim">No sections yet.</p>
            )}
            <div className="space-y-4">
              {course.modules.map((m) => (
                <div key={m.id}>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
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
      // Selection is the spec's row treatment: the `sel` tint plus a 2px
      // Klein edge inset on the leading side. No ring, no offset plate.
      className={`flex w-full items-start gap-3 p-2 text-left transition-colors duration-state ease-state ${
        active
          ? "surface-secondary ring-1 ring-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]"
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
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]" />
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
    "relative aspect-video w-24 shrink-0 overflow-hidden border border-[var(--hairline)] bg-[var(--surface-secondary)]";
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
          <PlayCircle className="h-6 w-6 text-white" />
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
 * What became of one playhead ping. These are NOT interchangeable and must not
 * read the same to the member:
 *   - "transient" — no answer at all (offline, DNS, aborted) or a 5xx. Worth
 *     another go, and only worth mentioning once it persists.
 *   - "preview"   — a 403 carrying `code: "read_only_session"`, i.e. the
 *     middleware's read-only wall (View as / Preview as a role / Student view).
 *     A DELIBERATE refusal for a viewer who is not the member: nothing is wrong
 *     with the lesson, and nothing the viewer does can change it inside the
 *     preview.
 *   - "blocked"   — any other 403. Something is refusing the write outright, so
 *     progress genuinely CANNOT be recorded in this session. Retrying is
 *     pointless, and telling the member to keep watching would be a lie.
 *   - "rejected"  — any other 4xx: a real client/server disagreement. Also not
 *     retryable, also not something more watching can fix.
 *
 * ONLY "transient" is retryable. That distinction is the whole reason this is an
 * enum rather than a boolean: offering a member a "Try again" button on a 403 —
 * which will answer identically forever — is the dead-end this file already
 * fixed once for the gate copy, re-created as a button.
 */
type PingOutcome = "ok" | "transient" | "preview" | "blocked" | "rejected";
type PingFailure = Exclude<PingOutcome, "ok">;

/** The one failure a manual retry can actually resolve. */
function isRetryable(failure: PingFailure): boolean {
  return failure === "transient";
}

/**
 * The colour a ping state is spoken in.
 *
 `--color-warning` rather than a raw Tailwind amber: this is 12px text, and the
 * contrast floor for body copy is 4.5:1. The token is measured for exactly that
 * (Day #8A5A00 = 5.68:1 on the ground, Night #E2C14B = 11.34:1) — the same
 * reason the retired amber-700/amber-400 pair was picked over amber-600, now
 * held in one place instead of restated per call site.
 *
 * "preview" is deliberately NOT amber. It is the one state that is not a fault —
 * a leader or admin previewing the course is being refused on purpose — and
 * painting a working-as-designed message in warning colours sends the only
 * person who ever sees it hunting a bug that does not exist.
 */
function pingToneClass(failure: PingFailure | null): string {
  return failure === "preview"
    ? "text-themed-muted"
    : "text-[var(--color-warning)]";
}

/**
 * What the member is told when pings are failing.
 *
 * None of these say "keep watching", which is the whole point: the gate copy
 * ("Watch to the end of the video to unlock Finish.") is actively false once
 * pings stop landing, because `canFinish` is re-read from the ping response and
 * nothing the member does to the video can move it. A student hitting this used
 * to get no feedback whatsoever and simply sat in front of a button that was
 * never going to appear.
 */
const PING_ERROR_COPY: Record<PingFailure, string> = {
  transient:
    "We can’t reach the server to save your progress. Check your connection. Finish stays locked until it saves.",
  // Not an error, and deliberately not phrased as one: the ONLY people who ever
  // see this are a leader/admin previewing the course as a student, and their
  // writes are refused on purpose. Saying "something went wrong" would send them
  // hunting a bug that is not there — this is the one failure state that is
  // working exactly as designed.
  preview:
    "You’re previewing this lesson, so watch progress isn’t recorded and Finish stays locked. Members see it unlock normally.",
  blocked:
    "Your progress isn’t being saved in this session, so Finish can’t unlock here. Try reloading the page.",
  rejected: "We couldn’t save your progress on this lesson. Reload the page and try again.",
};

/**
 * Shown after a manual retry that the SERVER ACCEPTED and which still did not
 * open the gate.
 *
 * This state is real and is not a bug: `maxPositionSec` may only advance as fast
 * as the server's own clock allows (lib/community/courses.ts `allowedMaxPosition`),
 * so playback that happened while pings were failing was never banked and cannot
 * be claimed retroactively by one catch-up ping. Reverting to "Watch to the end
 * of the video to unlock Finish." here would be the same lie this component
 * already removed elsewhere — the member DID watch to the end. Name the real
 * cause and give the one instruction that works.
 */
const RETRY_SAVED_STILL_LOCKED_COPY =
  "Saved, but the watch time we couldn’t send while the connection was down wasn’t recorded, so Finish is still locked. Play the video through once more to unlock it.";

/**
 * The disabled Finish button's hover/focus tooltip (owner-specified, verbatim
 * including the final period).
 *
 * This is a FIXED string — it does not vary with WHY `canFinish` is false
 * (ordinary "keep watching" vs. a stalled ping keeping the last-known gate
 * state at `false`). The owner's ask was specifically for this one line on
 * hover; the more precise reason (ping failures, preview mode, etc.) still
 * gets its own copy in `LessonFinishStatus`, which sits directly beneath the
 * button and needs no hover to be seen.
 */
const FINISH_DISABLED_TOOLTIP_COPY = "Complete the video entirely to mark as finished.";
/** Stable id: exactly one lesson is ever mounted at a time (LessonPlayer is
 *  keyed by lesson id), so a static id can't collide. */
const FINISH_DISABLED_TOOLTIP_ID = "lesson-finish-disabled-reason";

/**
 * The ANCHOR ping's retry budget: at most this many requests, never closer
 * together than ANCHOR_RETRY_GAP_SEC of playback, never two in flight at once.
 *
 * BOUNDED ON PURPOSE. `onTimeUpdate` fires roughly 4x/second, so "retry until it
 * works" is a request storm — 4 POSTs every second for as long as the failure
 * lasts, from every member watching. The budget below caps a total outage at 3
 * anchor requests before the ordinary 15s throttle takes over.
 *
 * The interval is measured in PLAYHEAD seconds rather than wall-clock, and that
 * is deliberate on three counts: the playhead is the same quantity the entire
 * finish gate is denominated in; `onTimeUpdate` only fires while the video is
 * genuinely playing, so a paused or backgrounded tab retries zero times instead
 * of burning a timer; and it needs no timer at all, so nothing can outlive the
 * component. 3 attempts across ~4s of playback rides out a dropped request or a
 * server blip without eating meaningfully into the very allowance the anchor
 * exists to protect — and past that the failure is not transient, so more
 * requests would not fix it.
 */
const ANCHOR_MAX_ATTEMPTS = 3;
const ANCHOR_RETRY_GAP_SEC = 2;

/**
 * How long a ping may stay in flight before it is abandoned as transient.
 *
 * This is what makes the anchor's in-flight guard SAFE. That guard suppresses
 * further anchors (and, before the anchor latches, the throttled path too) for
 * as long as a request is outstanding — which is correct, since piling requests
 * onto a stalled connection helps nobody, but it means a request that never
 * settles would silently end this lesson's pings altogether. A hung socket can
 * stay open for minutes. Bounding it turns that deadlock into an ordinary
 * transient failure, which the retry policy already knows how to handle.
 */
const PING_TIMEOUT_MS = 10_000;

/**
 * The result of one ping, as the UI needs it.
 *
 * `canFinish` is the server's gate verdict echoed back by an ACCEPTED ping, and
 * `null` whenever there is no verdict to report (the ping failed, or a 2xx body
 * that would not parse). Callers must distinguish `false` from `null`: "the
 * server says not yet" and "the server never answered" lead to completely
 * different copy.
 */
interface PingResult {
  outcome: PingOutcome;
  canFinish: boolean | null;
}

/**
 * POST one playhead ping and CLASSIFY the result. Pure transport — it holds no
 * component state, so the caller decides what the outcome means for the UI.
 */
async function deliverPing(
  lessonId: string,
  positionSec: number,
): Promise<{ outcome: PingOutcome; data?: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`/api/community/courses/lessons/${lessonId}/progress`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ positionSec: Math.floor(positionSec) }),
      signal: controller.signal,
    });
  } catch {
    return { outcome: "transient" }; // never got an answer, or timed out
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    if (res.status === 403) {
      // Separate the read-only PREVIEW wall from every other 403. The wall is
      // lib/community/mutation-guard.ts, which 403s every non-GET /api/ request
      // while a View-as / Preview-as-a-role / Student-view cookie is present and
      // tags the body `code: "read_only_session"`. Reading that code does not
      // widen the boundary by one byte — the request is still refused, and the
      // only client that can ever receive the response is the one that sent the
      // cookie. It just lets the UI stop calling a designed refusal a failure.
      const body = await res.json().catch(() => undefined);
      const code = (body as { code?: unknown } | undefined)?.code;
      return { outcome: code === "read_only_session" ? "preview" : "blocked" };
    }
    return { outcome: res.status >= 500 ? "transient" : "rejected" };
  }
  // A 2xx whose body will not parse still RECORDED the playhead; only the echoed
  // gate state is missing. That is not a delivery failure and must not be
  // reported as one.
  const data = await res.json().catch(() => undefined);
  return { outcome: "ok", data };
}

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

  // Why the member's pings are failing, once it is worth saying so. Null while
  // everything is landing (and reset the moment one does).
  const [pingError, setPingError] = useState<PingFailure | null>(null);
  const transientRun = useRef(0);
  // A manual retry is in flight (its own flag — `finishing` is a different
  // request and must not disable this button, or vice versa).
  const [retrying, setRetrying] = useState(false);
  // A manual retry the server ACCEPTED that still left the gate shut. Held
  // separately from `pingError` because it is not a failure: the write landed.
  const [savedStillLocked, setSavedStillLocked] = useState(false);
  // The playhead of the most recent ping that did NOT land — exactly what the
  // "Try again" button re-sends. Re-sending the failed request (rather than the
  // live playhead) is what makes the button honest after `onEnded`: the position
  // that failed to save IS the end of the video, and it stays that way however
  // the member pokes at the player afterwards.
  const pendingPosition = useRef<number | null>(null);

  // The playhead at which a ping was last DISPATCHED. See onTimeUpdate: this is
  // a rate limiter, not a record of what the server holds, and it advances on
  // dispatch rather than on success on purpose.
  const lastSent = useRef(lesson.lastPositionSec);
  // Has the first ping of this playback been ACCEPTED yet? That first one is an
  // ANCHOR and is deliberately NOT throttled — see onTimeUpdate. It latches on
  // success, never on dispatch.
  const anchored = useRef(false);
  const anchorAttempts = useRef(0);
  const anchorLastTrySec = useRef(Number.NEGATIVE_INFINITY);
  const anchorInFlight = useRef(false);
  // Whether onLoadedMetadata has already issued the resume seek. Until it has,
  // a timeupdate below the resume point is a pre-seek artifact; afterwards it is
  // the member deliberately scrubbing, and must not be ignored.
  const resumeSeekIssued = useRef(false);
  // The Finish affordance sits beside the lesson title, directly under the
  // video (owner 2026-07-26) — no longer a sticky bottom footer. That trades
  // away the old "reachable from anywhere on a 2000px lesson" guarantee, but
  // it is the explicit ask: the control is ALWAYS visible up front (grayed out
  // until unlocked) rather than appearing/being scrolled-to once the video
  // ends, so there is no "does it still exist" question to answer by
  // scrolling in the first place. The false→true focus-shift below still
  // makes the unlock itself perceptible without hunting for it.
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

  // Playhead pings — throttled by the caller. Re-reads canFinish/finished off
  // the response instead of guessing client-side, and REPORTS ITS OUTCOME back
  // to the caller rather than swallowing failures. A ping that vanishes silently
  // is exactly how a member ends up staring at "Watch to the end of the video to
  // unlock Finish." on a lesson they just watched end to end.
  const reportProgress = useCallback(
    async (positionSec: number, opts: { final?: boolean } = {}): Promise<PingResult> => {
      const { outcome, data } = await deliverPing(lesson.id, positionSec);

      if (outcome === "ok") {
        const gate = typeof data?.canFinish === "boolean" ? data.canFinish : null;
        if (gate !== null) setCanFinish(gate);
        if (typeof data?.finished === "boolean") setFinished(data.finished);
        transientRun.current = 0;
        pendingPosition.current = null;
        setPingError(null);
        return { outcome, canFinish: gate };
      }

      // Whatever failed, remember WHAT it was trying to say so a retry can say it
      // again. Set for every failure kind, not just the retryable one — the
      // button's availability is decided by `isRetryable`, in one place.
      pendingPosition.current = positionSec;

      if (outcome === "transient") {
        transientRun.current += 1;
        // One dropped ping is genuinely not worth a banner: the next one carries
        // the same information, because the server keeps a MONOTONIC high-water
        // mark and its allowance accrues from elapsed wall-clock time, not from
        // how many pings arrived. Speak up once it has failed twice running — or
        // at once on the FINAL ping, where there is no next one and staying
        // quiet would leave the member waiting on an unlock that is never
        // coming.
        if (opts.final || transientRun.current >= 2) setPingError("transient");
        return { outcome, canFinish: null };
      }

      // Preview, blocked or rejected: the server made a DECISION, it did not have
      // an accident. Say so immediately and stop implying that watching more helps.
      setPingError(outcome);
      return { outcome, canFinish: null };
    },
    [lesson.id],
  );

  /**
   * The way out of a failed final ping.
   *
   * Re-sends the ping that did not land. This is the ONLY in-page recourse a
   * member has once `onEnded` has fired: playback is over, so no further
   * `onTimeUpdate` ping is coming, and the gate cannot move without one. Before
   * this the member's only options were to reload (which resumes at a stale
   * position and re-watch from there) or to give up on the lesson.
   *
   * Offered ONLY for "transient" (see `isRetryable`). A 403/4xx answers
   * identically every time, so a button on those states would be a control that
   * cannot work — the exact defect class this repo fixed in task #47.
   *
   * A retry the server ACCEPTS may still leave Finish locked, because
   * `allowedMaxPosition` will not credit watch time that was never reported. That
   * is a distinct, honest state (`savedStillLocked`) rather than a silent revert
   * to the "watch to the end" copy the member has already satisfied.
   */
  async function retryPing() {
    const position = pendingPosition.current;
    if (position === null || retrying) return;
    setRetrying(true);
    setSavedStillLocked(false);
    try {
      // `final: true` — a manual retry is the member explicitly asking; a silent
      // second failure would be worse than the first.
      const { outcome, canFinish: gate } = await reportProgress(position, { final: true });
      if (outcome === "ok" && gate === false) setSavedStillLocked(true);
    } finally {
      setRetrying(false);
    }
  }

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
        setFinishError(data?.error ?? "Couldn't mark this lesson finished. Try again.");
      }
    } catch {
      setFinishError("Couldn't mark this lesson finished. Try again.");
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
    <div className="border border-[var(--hairline)] bg-[var(--surface)] p-4 sm:p-6">
      {/* 1. Video — the primary watch surface; what the finish gate measures. */}
      {lesson.hasVideo && (
        <div className="mb-4">
          {videoState === "ready" && videoUrl ? (
            <video
              src={videoUrl}
              controls
              autoPlay
              className="aspect-video w-full bg-black"
              onLoadedMetadata={(e) => {
                if (lesson.lastPositionSec > 0) {
                  e.currentTarget.currentTime = lesson.lastPositionSec;
                }
                // The resume seek has now been issued, so every later timeupdate
                // reports where the MEMBER is, not a pre-seek artifact. The
                // anchor guard below keys off this instead of comparing the
                // playhead to the resume point forever — that comparison never
                // stops being true if the stored resume point is past the end of
                // the media (a replaced or re-encoded video), or if the member
                // scrubs back before the anchor lands, and the lesson would then
                // never anchor at all.
                resumeSeekIssued.current = true;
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
                //
                // THE ANCHOR LATCHES ON SUCCESS, NEVER ON DISPATCH. Setting the
                // latch before the request resolved meant one failed first ping
                // — a blip, a 5xx, a 403 from a request-blocking middleware —
                // silently consumed the anchor and was never retried. Pings then
                // fell back to the 15s throttle, the server's first STORED ping
                // landed at playhead ~15, the ceiling clamped it to 10, and the
                // exact debt this anchor exists to prevent came straight back
                // for that session, invisibly.
                const t = v.currentTime;
                if (!anchored.current) {
                  // Until onLoadedMetadata has issued the resume seek, a
                  // playhead below the resume point is a pre-seek artifact:
                  // anchoring on it would rewrite the resume point back to 0
                  // (the server takes lastPositionSec verbatim, backwards
                  // included). Once the seek HAS been issued, a low playhead is
                  // the member scrubbing, and is anchored normally.
                  if (!resumeSeekIssued.current && t + 0.5 < lesson.lastPositionSec) return;
                  // Never two anchors in flight — onTimeUpdate fires ~4x/second,
                  // so without this a single slow request becomes a pile-up.
                  if (anchorInFlight.current) return;
                  // A scrub backwards re-arms the interval: playhead time, unlike
                  // wall-clock, can move backwards, and without this a rewind
                  // would stall every remaining retry.
                  if (t < anchorLastTrySec.current) {
                    anchorLastTrySec.current = Number.NEGATIVE_INFINITY;
                  }
                  if (t - anchorLastTrySec.current < ANCHOR_RETRY_GAP_SEC) return;
                  if (anchorAttempts.current >= ANCHOR_MAX_ATTEMPTS) {
                    // Budget spent. Hand over to the throttled path rather than
                    // hammering: a later ping may still get through, and the
                    // member has already been told (see reportProgress).
                    anchored.current = true;
                    return;
                  }
                  anchorAttempts.current += 1;
                  anchorLastTrySec.current = t;
                  anchorInFlight.current = true;
                  lastSent.current = t;
                  void reportProgress(t).then(({ outcome }) => {
                    anchorInFlight.current = false;
                    // Latch on success — or on a verdict that retrying cannot
                    // change. A 403 or a 400 will fail identically every time,
                    // so burning the remaining attempts on it buys nothing.
                    if (outcome !== "transient") anchored.current = true;
                  });
                  return;
                }
                // Thereafter, throttle progress pings to ~every 15s.
                //
                // `lastSent` advances on DISPATCH, not on success, and that is a
                // deliberate decision rather than an oversight. It is a rate
                // limiter, not a mirror of server state: latch it on success and
                // a failing server turns this handler's ~4 events/second into 4
                // POSTs per second for as long as the failure lasts. Nothing is
                // actually lost by letting it advance — `maxPositionSec` is a
                // monotonic high-water mark and `allowedMaxPosition` accrues on
                // ELAPSED TIME rather than on ping count, so the next ping 15s
                // later carries strictly more progress at no extra cost. The
                // anchor above is the one exception, because it is the only ping
                // whose TIMING is load-bearing: it starts the server's clock.
                //
                // A backwards jump re-arms the interval, for the same reason the
                // anchor's does: playhead time can move backwards. Without it, a
                // member who replays a finished lesson (the recourse the footer
                // offers when a retry banked less than the full video) sends NO
                // pings at all until the playhead climbs back past the old
                // dispatch point + 15 — which, on a replay, it never does. The
                // throttle is still 15 playhead-seconds between dispatches, so
                // this cannot become a request storm.
                if (t < lastSent.current) lastSent.current = t;
                if (t - lastSent.current >= 15) {
                  lastSent.current = t;
                  void reportProgress(t);
                }
              }}
              // `final` — nothing follows this one, so if it fails there is no
              // later ping to quietly fix it and the member must be told now.
              onEnded={(e) => void reportProgress(e.currentTarget.duration, { final: true })}
            />
          ) : videoState === "error" ? (
            <div className="flex aspect-video flex-col items-center justify-center gap-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] text-themed-muted">
              <VideoOff className="h-7 w-7 text-themed-dim" />
              <p className="text-sm">Video unavailable</p>
              <p className="text-xs text-themed-dim">
                It may still be processing. Try again in a moment.
              </p>
            </div>
          ) : (
            <div className="flex aspect-video items-center justify-center border border-[var(--hairline)] bg-[var(--surface-secondary)]">
              <RippleLoader
                variant="inline"
                hideLabel
                color="current"
                label="Loading video"
                size={24}
                className="text-themed-dim"
              />
            </div>
          )}
        </div>
      )}

      {/* Lesson title + the Finish affordance, "up here" beside it (owner
          2026-07-26) rather than in a footer below everything. `min-w-0` on
          the title is load-bearing at 390px: without it a long title cannot
          shrink to make room for the button beside it and the row overflows
          — the same class of fix as the aside's `min-w-0` above. Mutually
          exclusive with the Finish control: a finished lesson shows the
          Completed pill and nothing else here. */}
      <div className="flex items-start justify-between gap-3">
        <h2 className="min-w-0 flex-1 text-heading-2 text-themed">{lesson.title}</h2>
        {finished ? (
          <LessonCompletedPill />
        ) : (
          <LessonFinishButton
            canFinish={canFinish}
            finishing={finishing}
            onFinish={() => void finish()}
            finishRef={finishRef}
          />
        )}
      </div>

      {/* The gate reason / write-failure recovery copy moves up alongside the
          button (see the finishRef comment above for why) rather than staying
          behind at the old sticky-footer spot. */}
      {!finished && (
        <LessonFinishStatus
          canFinish={canFinish}
          finishError={finishError}
          pingError={pingError}
          savedStillLocked={savedStillLocked}
          retrying={retrying}
          canRetry={pendingPosition.current !== null}
          onRetry={() => void retryPing()}
        />
      )}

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
                className="flex items-center justify-between gap-3 border border-[var(--border-strong)] bg-[var(--surface-secondary)] px-4 py-3 transition-colors duration-state ease-state hover:border-[var(--color-primary)] sm:hidden"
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
                  className="h-[420px] w-full border border-[var(--hairline)] bg-white lg:h-[520px]"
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
              This PDF is unavailable: it may still be processing.
            </p>
          ) : (
            <div className="flex h-32 items-center justify-center border border-[var(--hairline)] bg-[var(--surface-secondary)]">
              <RippleLoader
                variant="inline"
                hideLabel
                color="current"
                label="Loading PDF"
                size={24}
                className="text-themed-dim"
              />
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
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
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

      {(lesson.orgResources ?? []).length > 0 && (
        <OrgResourceAttachmentList
          resources={lesson.orgResources ?? []}
          wrapperClassName="mt-5 border-t border-themed pt-4"
        />
      )}

    </div>
  );
}

/** The "Completed" pill shown in the title row once a lesson is finished — in
 *  place of the Finish control, never alongside it. Exported so the visual
 *  harness renders the same markup rather than a copy that can drift. */
export function LessonCompletedPill() {
  return (
    // V2.1 § Status: "Never a filled pill. Tag variant: 1px current-color
    // border, 2px radius, transparent fill."
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-sm border border-current bg-transparent px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--color-success)]">
      <CheckCircle2 className="h-3.5 w-3.5" /> Completed
    </span>
  );
}

/**
 * The Finish control itself — beside the lesson title (owner 2026-07-26), not
 * a sticky bottom footer. ALWAYS rendered while the lesson isn't finished:
 * grayed out and non-actionable while `canFinish` is false, active once it
 * flips true. Never simply absent — that was the old behaviour this replaces.
 *
 * THE DISABLED-BUTTON TRAP: a native `disabled` attribute stops a `<button>`
 * from firing mouse events in most browsers — no `hover`, no `mouseenter` —
 * and a `title` on it is not reliably shown either. Hanging a tooltip off a
 * natively-disabled button ships a tooltip that silently never appears. So
 * the "locked" state uses `aria-disabled` instead (communicates
 * non-operability to assistive tech without touching real interactivity) plus
 * a GUARDED no-op `onClick`, and the tooltip is an ordinary DOM node revealed
 * by CSS on `:hover`/`:focus-within` of a wrapping element — not the native
 * `title` attribute, which Playwright cannot reliably prove rendered (it's
 * drawn outside the page's own render tree). The button stays in the natural
 * tab order on purpose (no `tabIndex={-1}`) so a keyboard user reaches it,
 * hears/sees it announced as unavailable, and can still reveal the reason via
 * focus — removing it from the tab order would un-announce it, which the caller
 * must not do.
 *
 * TOUCH: there is no hover on touch, so the tooltip alone is not an answer at
 * 390px. `LessonFinishStatus`, rendered directly beneath this button, carries
 * the same reason as an always-visible, non-hover paragraph — see there.
 *
 * `finishing` (mid-submit) still uses the native `disabled` attribute: no
 * tooltip is needed for that transient state (a spinner communicates it),
 * so none of the hover-blocking trap above applies to it.
 */
export function LessonFinishButton({
  canFinish,
  finishing,
  onFinish,
  finishRef,
}: {
  canFinish: boolean;
  finishing: boolean;
  onFinish: () => void;
  finishRef?: Ref<HTMLButtonElement>;
}) {
  const locked = !canFinish;

  return (
    <span className="group/finish relative inline-block shrink-0">
      <button
        ref={finishRef}
        type="button"
        aria-disabled={locked || undefined}
        aria-describedby={locked ? FINISH_DISABLED_TOOLTIP_ID : undefined}
        disabled={finishing}
        onClick={() => {
          // Guarded no-op rather than native `disabled` — see the component
          // doc comment. `finishing` is still checked here too, belt and
          // suspenders with the native `disabled` above.
          if (locked || finishing) return;
          onFinish();
        }}
        className={`inline-flex min-h-[44px] items-center gap-1.5 border px-3.5 py-2 text-body-sm font-medium transition-colors duration-state ease-state ${
          locked
            ? "cursor-not-allowed border-[var(--hairline)] bg-[var(--surface-secondary)] text-themed-dim"
            : "border-[var(--accent-fill-border)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] disabled:opacity-60"
        }`}
      >
        {finishing ? (
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Finishing"
            size={16}
          />
        ) : (
          <CheckCircle2 className="h-4 w-4" />
        )}
        {finishing ? "Finishing…" : "Finish"}
      </button>
      {locked && (
        <span
          id={FINISH_DISABLED_TOOLTIP_ID}
          role="tooltip"
          className="pointer-events-none absolute right-0 top-full z-20 mt-2 w-52 border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-themed opacity-0 transition-opacity duration-reveal ease-state group-hover/finish:opacity-100 group-focus-within/finish:opacity-100"
        >
          {FINISH_DISABLED_TOOLTIP_COPY}
        </span>
      )}
    </span>
  );
}

/**
 * The gate-reason / write-failure recovery copy that used to share a sticky
 * footer with the Finish button. Moved up to sit directly beneath the title
 * row alongside `LessonFinishButton` (owner 2026-07-26) rather than staying
 * behind at the bottom of a lesson that can run ~2000px (video + PDF + text):
 * the retry affordance and the "why is it locked" reason are exactly as much
 * a function of the button's actionability as the button itself, so leaving
 * them at the old spot would have split one control across a scroll a member
 * should not have to make.
 *
 * `role="status" aria-live="polite"` is preserved so a state change (e.g. a
 * dropped ping) is still announced to a screen reader without requiring focus
 * to be on this element.
 *
 * Exported and fully props-driven so the visual harness
 * (app/review/harness/lesson-finish-footer) renders the REAL component in every
 * state rather than a copy that silently drifts from it — see e2e/visual/README.
 */
export function LessonFinishStatus({
  canFinish,
  finishError,
  pingError,
  savedStillLocked,
  retrying,
  canRetry,
  onRetry,
}: {
  canFinish: boolean;
  finishError: string | null;
  pingError: PingFailure | null;
  savedStillLocked: boolean;
  retrying: boolean;
  /** Is there a failed ping to re-send at all? False before anything has failed. */
  canRetry: boolean;
  onRetry: () => void;
}) {
  // The retry affordance appears ONLY where it can actually work: there has to be
  // a re-sendable failed ping, and the failure has to be the kind a second
  // attempt can resolve. A 403 or a 400 answers identically every time, so a
  // button there would be theatre. `savedStillLocked` gets no button either — the
  // ping it would re-send has already been accepted, and the thing that is
  // missing is watch time, which only playback can supply. The copy says exactly
  // that instead.
  const showRetry = canRetry && pingError !== null && isRetryable(pingError);
  // Nothing to show (unlocked, no error) collapses the spacing to zero — but
  // the `role="status"` div below stays mounted regardless (see doc comment):
  // only its CONTENT is conditional, never its presence, so an aria-live
  // region that already exists in the DOM is what changes, which is what
  // makes screen readers reliably announce the change at all.
  const hasContent = Boolean(pingError || savedStillLocked || !canFinish || finishError);

  return (
    <div className={hasContent ? "mt-2" : undefined}>
      <div role="status" aria-live="polite">
        {pingError || savedStillLocked ? (
          // The gate copy is FALSE in both of these: `canFinish` only ever changes
          // in a ping response, so no amount of further watching unlocks anything
          // until one lands — and once one HAS landed and still said no, the
          // member has already done the watching the gate copy asks for. Say what
          // is actually wrong instead, and offer the way out when there is one.
          //
          // Below `sm` the button drops UNDER the copy instead of squeezing it:
          // at 390px a side-by-side layout leaves the message ~200px wide and
          // four lines tall, which is the state a member reads when they are
          // already frustrated.
          <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
            <p className={`min-w-0 text-xs sm:flex-1 ${pingToneClass(pingError)}`}>
              {pingError ? PING_ERROR_COPY[pingError] : RETRY_SAVED_STILL_LOCKED_COPY}
            </p>
            {showRetry && (
              <button
                onClick={onRetry}
                disabled={retrying}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 border border-[var(--border-strong)] px-3 py-2 text-xs font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                {retrying && (
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    label="Saving"
                    size={14}
                  />
                )}
                {retrying ? "Saving…" : "Try again"}
              </button>
            )}
          </div>
        ) : (
          !canFinish && (
            // The TOUCH- and screen-reader-reachable equivalent of the hover
            // tooltip on the disabled Finish button above: always visible, no
            // interaction required. Wording differs slightly from the tooltip
            // on purpose (this one names the unlock action explicitly) but
            // means the same thing.
            <p className="text-xs text-themed-muted">
              Watch to the end of the video to unlock Finish.
            </p>
          )
        )}
      </div>
      {finishError && (
        <p role="alert" className="mt-2 text-xs text-[var(--color-danger)]">
          {finishError}
        </p>
      )}
    </div>
  );
}
