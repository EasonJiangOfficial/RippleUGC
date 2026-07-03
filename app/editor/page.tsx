"use client";

/**
 * Editor workspace dashboard — the assigned students an editor works with, and
 * for each, that student's videos in the EDITING creative phase. Data comes
 * from GET /api/editor/videos, which is org + assignment-scoped server-side (an
 * editor only ever sees their own assigned students, within their org).
 *
 * Each row carries a per-row workflow: Not started editing → Editing → Done.
 * "Start editing" begins the edit (NOT_STARTED → IN_PROGRESS); "Finish" sends
 * the video to feedback (IN_PROGRESS → DONE, which flips the creator's phase
 * EDITING → FEEDBACK and drops the row off this board). MONEY-FREE by
 * construction: the endpoint returns no earnings/pay/payout fields, so nothing
 * money-related can render here.
 */
import { useEffect, useMemo, useState } from "react";
import { Clock, Film, Layers, Play, Send, Users } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";

// ─── API response shape (mirrors app/api/editor/videos/route.ts) ─────────────

type EditorState = "NOT_STARTED" | "IN_PROGRESS" | "DONE";

interface EditorVideo {
  id: string;
  description: string;
  script: string | null;
  editorState: EditorState;
  scheduledAt: string;
  campaign: { id: string; name: string } | null;
  video: {
    id: string;
    filename: string;
    durationSec: number | null;
    url: string | null;
    thumbnailUrl: string | null;
  } | null;
}

interface EditorStudent {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  videos: EditorVideo[];
}

// ─── Presentational helpers ──────────────────────────────────────────────────

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatDuration(sec: number | null): string | null {
  if (sec == null || !Number.isFinite(sec)) return null;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function EditorDashboardPage() {
  const [students, setStudents] = useState<EditorStudent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/editor/videos")
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load (${res.status})`);
        return res.json();
      })
      .then((data) => {
        if (active) setStudents(data.students ?? []);
      })
      .catch((e) => {
        if (active) setError(e.message ?? "Something went wrong");
      });
    return () => {
      active = false;
    };
  }, []);

  const totalEditing = useMemo(
    () => (students ?? []).reduce((n, s) => n + s.videos.length, 0),
    [students],
  );

  // START editing: NOT_STARTED → IN_PROGRESS. Keeps the row on the board and
  // flips its badge/button to the "Editing / Finish" state.
  async function startEditing(postId: string) {
    setPendingId(postId);
    setRowError(null);
    try {
      const res = await fetch(`/api/editor/videos/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "START" }),
      });
      if (!res.ok) {
        setRowError(postId);
        return;
      }
      setStudents((prev) =>
        (prev ?? []).map((s) => ({
          ...s,
          videos: s.videos.map((v) =>
            v.id === postId ? { ...v, editorState: "IN_PROGRESS" } : v,
          ),
        })),
      );
    } catch {
      setRowError(postId);
    } finally {
      setPendingId(null);
    }
  }

  // FINISH: IN_PROGRESS → DONE. Moves the video to the feedback phase, so it
  // leaves the EDITING bucket this board shows.
  async function finishEditing(postId: string) {
    setPendingId(postId);
    setRowError(null);
    try {
      const res = await fetch(`/api/editor/videos/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "FINISH" }),
      });
      if (!res.ok) {
        setRowError(postId);
        return;
      }
      // Remove the row — it has left the EDITING bucket this dashboard shows.
      setStudents((prev) =>
        (prev ?? []).map((s) => ({
          ...s,
          videos: s.videos.filter((v) => v.id !== postId),
        })),
      );
    } catch {
      setRowError(postId);
    } finally {
      setPendingId(null);
    }
  }

  if (error) {
    return (
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
    );
  }

  if (students === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Your students</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          Videos your assigned students have in editing. Send one back for
          feedback when the edit is ready.
          {students.length > 0 && (
            <>
              {" "}
              <span className="text-[var(--glass-text-dim)]">
                {students.length} student{students.length === 1 ? "" : "s"} ·{" "}
                {totalEditing} in editing
              </span>
            </>
          )}
        </p>
      </div>

      {students.length === 0 ? (
        <GlassCard className="flex flex-col items-center gap-3 py-12 text-center">
          <Users className="h-8 w-8 text-[var(--glass-text-dim)]" />
          <div>
            <p className="text-base font-semibold text-themed">
              No students assigned yet
            </p>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              Once your community assigns a student to you, their editing videos
              show up here.
            </p>
          </div>
        </GlassCard>
      ) : (
        <div className="space-y-5">
          {students.map((student) => (
            <GlassCard key={student.id} className="space-y-4">
              {/* Student header */}
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-sm font-semibold text-themed">
                  {initials(student.name, student.email)}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-base font-semibold text-themed">
                    {student.name ?? student.email}
                  </p>
                  <p className="truncate text-xs text-[var(--glass-text-muted)]">
                    {student.videos.length} in editing
                  </p>
                </div>
              </div>

              {student.videos.length === 0 ? (
                <p className="text-xs text-[var(--glass-text-muted)]">
                  No videos in the editing phase right now.
                </p>
              ) : (
                <div className="space-y-3">
                  {student.videos.map((video) => (
                    <VideoRow
                      key={video.id}
                      video={video}
                      pending={pendingId === video.id}
                      error={rowError === video.id}
                      onStart={() => startEditing(video.id)}
                      onFinish={() => finishEditing(video.id)}
                    />
                  ))}
                </div>
              )}
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}

interface VideoRowProps {
  video: EditorVideo;
  pending: boolean;
  error: boolean;
  onStart: () => void;
  onFinish: () => void;
}

const STATE_BADGE: Record<EditorState, { label: string; className: string }> = {
  NOT_STARTED: {
    label: "Not started editing",
    className:
      "bg-slate-500/15 text-slate-600 dark:text-slate-300",
  },
  IN_PROGRESS: {
    label: "Editing",
    className:
      "bg-purple-500/15 text-purple-600 dark:text-purple-300",
  },
  DONE: {
    label: "Done",
    className: "bg-green-500/15 text-green-600 dark:text-green-300",
  },
};

function VideoRow({ video, pending, error, onStart, onFinish }: VideoRowProps) {
  const duration = formatDuration(video.video?.durationSec ?? null);
  const badge = STATE_BADGE[video.editorState] ?? STATE_BADGE.NOT_STARTED;
  return (
    <div className="flex flex-col gap-4 rounded-xl bg-[var(--surface-secondary)] p-3 sm:flex-row">
      {/* Video preview */}
      <div className="relative w-full shrink-0 overflow-hidden rounded-lg bg-black/10 sm:w-44">
        {video.video?.url ? (
          <video
            src={video.video.url}
            poster={video.video.thumbnailUrl ?? undefined}
            controls
            preload="metadata"
            className="aspect-video w-full object-cover"
          />
        ) : (
          <div className="flex aspect-video w-full items-center justify-center text-[var(--glass-text-dim)]">
            <Film className="h-6 w-6" />
          </div>
        )}
        {duration && (
          <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white">
            {duration}
          </span>
        )}
      </div>

      {/* Info */}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
          >
            {badge.label}
          </span>
          {video.campaign && (
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--glass-text-muted)]">
              <Layers className="h-3 w-3" />
              {video.campaign.name}
            </span>
          )}
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--glass-text-dim)]">
            <Clock className="h-3 w-3" />
            {formatDate(video.scheduledAt)}
          </span>
        </div>

        <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-sm text-themed">
          {video.description || (
            <span className="text-[var(--glass-text-dim)]">No caption</span>
          )}
        </p>

        {video.script && (
          <p className="mt-2 line-clamp-2 whitespace-pre-wrap text-xs text-[var(--glass-text-muted)]">
            <span className="font-medium">Script notes: </span>
            {video.script}
          </p>
        )}

        {video.video?.filename && (
          <p className="mt-2 truncate text-[11px] text-[var(--glass-text-dim)]">
            {video.video.filename}
          </p>
        )}

        <div className="mt-3 flex items-center gap-3">
          {video.editorState === "NOT_STARTED" ? (
            <button
              type="button"
              onClick={onStart}
              disabled={pending}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--color-primary)] px-3 py-2 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-60"
            >
              <Play className="h-4 w-4" />
              {pending ? "Starting…" : "Start editing"}
            </button>
          ) : (
            <button
              type="button"
              onClick={onFinish}
              disabled={pending}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--color-primary)] px-3 py-2 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-60"
            >
              <Send className="h-4 w-4" />
              {pending ? "Sending…" : "Finish · Send to Feedback"}
            </button>
          )}
          {error && (
            <span className="text-xs text-[var(--color-danger)]">
              Couldn&apos;t update — try again.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
