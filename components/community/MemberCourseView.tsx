"use client";

/**
 * Member-facing course view (Whop-style): a prominent main pane (large video
 * player + lesson title + rich text + resources) beside a clean lesson list
 * where every row shows a first-frame thumbnail on the LEFT and text on the
 * RIGHT (title + excerpt + duration + a progress checkmark).
 *
 * Every lesson opens on click — a text-only lesson (no video) still shows its
 * description and resource links; a video lesson streams via a short-lived
 * signed Supabase URL from /play and reports watch progress (>=90% auto-
 * completes any linked roadmap step).
 *
 * Backed by /api/community/member/course + /api/community/courses/lessons/[id]/
 * play + /progress.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2, PlayCircle, CheckCircle2, FileText, FileType2, VideoOff, LinkIcon } from "lucide-react";

type LessonContentType = "VIDEO" | "PDF" | "TEXT";

interface Resource {
  label: string;
  url: string;
}
interface Lesson {
  id: string;
  title: string;
  description: string | null;
  contentType: LessonContentType;
  textContent: string | null;
  durationSec: number | null;
  hasVideo: boolean;
  hasPdf: boolean;
  previewUrl: string | null;
  pdfUrl: string | null;
  watched: boolean;
  resources: Resource[] | null;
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

      {/* Lesson list */}
      <aside className="space-y-6">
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
          {lesson.watched && (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
          )}
        </div>
        {lesson.description && (
          <p className="mt-0.5 line-clamp-2 text-xs text-themed-muted">{lesson.description}</p>
        )}
        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-themed-dim">
          {lesson.contentType === "PDF" ? (
            <>
              <FileType2 className="h-3 w-3" />
              <span>PDF</span>
            </>
          ) : lesson.contentType === "TEXT" ? (
            <>
              <FileText className="h-3 w-3" />
              <span>Text</span>
            </>
          ) : (
            <>
              <PlayCircle className="h-3 w-3" />
              <span>Video</span>
            </>
          )}
          {lesson.durationSec ? <span>· {formatDuration(lesson.durationSec)}</span> : null}
        </div>
      </div>
    </button>
  );
}

/** Row thumbnail: muted first-frame preview for video, icon tile otherwise. */
function LessonThumb({ lesson }: { lesson: Lesson }) {
  const base =
    "relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg surface-secondary";
  if (lesson.hasVideo && lesson.previewUrl) {
    return (
      <div className={base}>
        {/* Metadata-only preload, no autoplay — just the first frame. */}
        <video
          src={`${lesson.previewUrl}#t=0.1`}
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
      {lesson.contentType === "PDF" ? (
        <FileType2 className="h-6 w-6 text-themed-dim" />
      ) : lesson.hasVideo ? (
        <PlayCircle className="h-6 w-6 text-themed-dim" />
      ) : (
        <FileText className="h-6 w-6 text-themed-dim" />
      )}
    </div>
  );
}

type MediaState = "idle" | "loading" | "ready" | "error";

function LessonPlayer({ lesson }: { lesson: Lesson }) {
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<MediaState>(lesson.hasVideo ? "loading" : "idle");
  const [done, setDone] = useState(lesson.watched);
  const lastSent = useRef(0);

  const resources = useMemo(() => toResources(lesson.resources), [lesson.resources]);

  useEffect(() => {
    setDone(lesson.watched);
    if (!lesson.hasVideo) {
      setUrl(null);
      setState("idle");
      return;
    }
    setUrl(null);
    setState("loading");
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/community/courses/lessons/${lesson.id}/play`);
        const data = res.ok ? await res.json() : null;
        if (cancelled) return;
        if (data?.url) {
          setUrl(data.url);
          setState("ready");
        } else {
          setState("error");
        }
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [lesson.id, lesson.hasVideo, lesson.watched]);

  const report = useCallback(
    async (positionSec: number, completed = false) => {
      await fetch(`/api/community/courses/lessons/${lesson.id}/progress`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ positionSec: Math.floor(positionSec), completed }),
      })
        .then((r) => r.ok && r.json())
        .then((d) => d?.watched && setDone(true))
        .catch(() => {});
    },
    [lesson.id],
  );

  return (
    <div className="rounded-2xl surface-card p-4 sm:p-6">
      {/* Media area — only for video lessons. */}
      {lesson.hasVideo && (
        <div className="mb-4">
          {state === "ready" && url ? (
            <video
              src={url}
              controls
              autoPlay
              className="aspect-video w-full rounded-xl bg-black"
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                // Throttle progress pings to ~every 15s.
                if (v.currentTime - lastSent.current >= 15) {
                  lastSent.current = v.currentTime;
                  void report(v.currentTime);
                }
              }}
              onEnded={(e) => void report(e.currentTarget.duration, true)}
            />
          ) : state === "error" ? (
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
        {done && (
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

      {/* PDF lesson — inline embed + an open-in-new-tab fallback. */}
      {lesson.contentType === "PDF" && lesson.pdfUrl && (
        <div className="mt-4">
          <iframe
            src={lesson.pdfUrl}
            title={lesson.title}
            className="h-[70vh] w-full rounded-xl border border-themed bg-white"
          />
          <a
            href={lesson.pdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-flex items-center gap-1.5 text-sm text-[var(--color-primary)] hover:underline"
          >
            <FileType2 className="h-3.5 w-3.5 shrink-0" />
            Open PDF in a new tab
          </a>
        </div>
      )}
      {lesson.contentType === "PDF" && !lesson.pdfUrl && (
        <p className="mt-3 text-sm text-themed-dim">
          This PDF is unavailable — it may still be processing.
        </p>
      )}

      {/* TEXT lesson — the written body lives in textContent (the owner's
          uploaded "text"), distinct from the short description above. */}
      {lesson.contentType === "TEXT" && lesson.textContent && (
        <div className="mt-4 whitespace-pre-line text-sm leading-relaxed text-themed">
          {lesson.textContent}
        </div>
      )}

      {!lesson.hasVideo &&
        !lesson.description &&
        !(lesson.contentType === "PDF" && lesson.pdfUrl) &&
        !(lesson.contentType === "TEXT" && lesson.textContent) && (
          <p className="mt-3 text-sm text-themed-dim">This lesson has no content yet.</p>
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
    </div>
  );
}
