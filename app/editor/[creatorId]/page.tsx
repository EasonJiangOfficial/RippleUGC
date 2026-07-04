"use client";

/**
 * Editor per-student view — /editor/[creatorId].
 *
 * Shows ONE assigned student's EDITING-phase videos with the START/FINISH
 * workflow. Data from GET /api/editor/creators/[id]/videos (assignment-scoped,
 * IDOR guard). MONEY-FREE by construction.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  Clock,
  Film,
  Layers,
  Play,
  Send,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";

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

interface StudentHead {
  id: string;
  name: string | null;
  email: string;
}

interface CreatorVideosResponse {
  student: StudentHead;
  videos: EditorVideo[];
}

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

const STATE_BADGE: Record<EditorState, { label: string; className: string }> = {
  NOT_STARTED: {
    label: "Not started editing",
    className: "bg-slate-500/15 text-slate-600 dark:text-slate-300",
  },
  IN_PROGRESS: {
    label: "Editing",
    className: "bg-purple-500/15 text-purple-600 dark:text-purple-300",
  },
  DONE: {
    label: "Done",
    className: "bg-green-500/15 text-green-600 dark:text-green-300",
  },
};

interface VideoRowProps {
  video: EditorVideo;
  pending: boolean;
  error: boolean;
  onStart: () => void;
  onFinish: () => void;
}

function VideoRow({ video, pending, error, onStart, onFinish }: VideoRowProps) {
  const duration = formatDuration(video.video?.durationSec ?? null);
  const badge = STATE_BADGE[video.editorState] ?? STATE_BADGE.NOT_STARTED;

  return (
    <div className="flex flex-col gap-4 rounded-xl bg-[var(--surface-secondary)] p-3 sm:flex-row">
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

export default function EditorCreatorVideosPage() {
  const params = useParams<{ creatorId: string }>();
  const creatorId = params?.creatorId;
  const [student, setStudent] = useState<StudentHead | null>(null);
  const [videos, setVideos] = useState<EditorVideo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!creatorId) return;
    try {
      const res = await fetch(`/api/editor/creators/${creatorId}/videos`);
      if (res.status === 404) {
        throw new Error("This student isn't assigned to you.");
      }
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const json = (await res.json()) as CreatorVideosResponse;
      setStudent(json.student);
      setVideos(json.videos ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, [creatorId]);

  useEffect(() => {
    void load();
  }, [load]);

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
      setVideos((prev) =>
        prev.map((v) =>
          v.id === postId ? { ...v, editorState: "IN_PROGRESS" } : v,
        ),
      );
    } catch {
      setRowError(postId);
    } finally {
      setPendingId(null);
    }
  }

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
      setVideos((prev) => prev.filter((v) => v.id !== postId));
    } catch {
      setRowError(postId);
    } finally {
      setPendingId(null);
    }
  }

  const backLink = (
    <Link
      href="/editor"
      className="mb-2 inline-flex items-center gap-1 text-xs text-[var(--glass-text-muted)] transition-colors hover:text-themed"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      Back to students
    </Link>
  );

  if (error) {
    return (
      <div className="space-y-4">
        {backLink}
        <GlassCard className="text-center">
          <p className="text-sm text-[var(--color-danger)]">{error}</p>
        </GlassCard>
      </div>
    );
  }

  if (student === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const label = student.name ?? student.email;

  return (
    <div className="space-y-6">
      <div>
        {backLink}
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-sm font-semibold text-themed">
            {initials(student.name, student.email)}
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-bold text-themed">{label}</h1>
            <p className="truncate text-xs text-[var(--glass-text-muted)]">
              {student.email}
            </p>
          </div>
        </div>
        <p className="mt-2 text-sm text-[var(--glass-text-muted)]">
          {videos.length} video{videos.length === 1 ? "" : "s"} in editing.
        </p>
      </div>

      {videos.length === 0 ? (
        <GlassCard className="flex flex-col items-center gap-3 py-12 text-center">
          <Film className="h-8 w-8 text-[var(--glass-text-dim)]" />
          <div>
            <p className="text-base font-semibold text-themed">
              Nothing in editing right now
            </p>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              When this student moves a video into the editing phase, it shows up
              here.
            </p>
          </div>
        </GlassCard>
      ) : (
        <GlassCard className="space-y-3">
          {videos.map((video) => (
            <VideoRow
              key={video.id}
              video={video}
              pending={pendingId === video.id}
              error={rowError === video.id}
              onStart={() => startEditing(video.id)}
              onFinish={() => finishEditing(video.id)}
            />
          ))}
        </GlassCard>
      )}
    </div>
  );
}
