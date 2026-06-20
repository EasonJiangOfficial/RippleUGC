"use client";

/**
 * Member-facing course view: published modules → lessons; click a lesson to play
 * it (short-lived signed Supabase URL) and report watch progress (>=90% auto-
 * completes any linked roadmap step). Backed by /api/community/member/course +
 * /api/community/courses/lessons/[id]/play + /progress.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, PlayCircle, CheckCircle2 } from "lucide-react";

interface Lesson {
  id: string;
  title: string;
  description: string | null;
  durationSec: number | null;
  hasVideo: boolean;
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

export function MemberCourseView({ communityId }: { communityId: string }) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<Lesson | null>(null);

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

  if (loading) {
    return (
      <div className="flex min-h-[30vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
      </div>
    );
  }
  if (courses.length === 0) {
    return <p className="text-sm text-themed-muted">No course content yet.</p>;
  }

  return (
    <div className="grid gap-6 md:grid-cols-[1fr_320px]">
      <div className="min-w-0">
        {active ? (
          <LessonPlayer lesson={active} />
        ) : (
          <div className="flex min-h-[240px] items-center justify-center rounded-2xl surface-card text-sm text-themed-muted">
            Pick a lesson to start watching →
          </div>
        )}
      </div>

      <aside className="space-y-5">
        {courses.map((course) => (
          <div key={course.id}>
            <h3 className="mb-2 text-sm font-semibold text-themed">{course.title}</h3>
            {course.modules.map((m) => (
              <div key={m.id} className="mb-3">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-themed-dim">{m.title}</p>
                <ul className="space-y-1">
                  {m.lessons.map((l) => (
                    <li key={l.id}>
                      <button
                        onClick={() => l.hasVideo && setActive(l)}
                        disabled={!l.hasVideo}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition ${
                          active?.id === l.id
                            ? "surface-secondary text-themed"
                            : "text-themed-muted hover:text-themed disabled:opacity-50"
                        }`}
                      >
                        <PlayCircle className="h-4 w-4 shrink-0" />
                        <span className="truncate">{l.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ))}
      </aside>
    </div>
  );
}

function LessonPlayer({ lesson }: { lesson: Lesson }) {
  const [url, setUrl] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const lastSent = useRef(0);

  useEffect(() => {
    setUrl(null);
    setDone(false);
    void (async () => {
      const res = await fetch(`/api/community/courses/lessons/${lesson.id}/play`);
      if (res.ok) setUrl((await res.json()).url);
    })();
  }, [lesson.id]);

  const report = useCallback(
    async (positionSec: number, completed = false) => {
      await fetch(`/api/community/courses/lessons/${lesson.id}/progress`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ positionSec: Math.floor(positionSec), completed }),
      }).then((r) => r.ok && r.json())
        .then((d) => d?.watched && setDone(true))
        .catch(() => {});
    },
    [lesson.id],
  );

  return (
    <div className="rounded-2xl surface-card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-themed">{lesson.title}</h2>
        {done && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-500">
            <CheckCircle2 className="h-4 w-4" /> Completed
          </span>
        )}
      </div>
      {url ? (
        <video
          src={url}
          controls
          className="aspect-video w-full rounded-lg bg-black"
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
      ) : (
        <div className="flex aspect-video items-center justify-center rounded-lg surface-secondary">
          <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
        </div>
      )}
      {lesson.description && (
        <p className="mt-3 whitespace-pre-line text-sm text-themed-muted">{lesson.description}</p>
      )}
    </div>
  );
}
