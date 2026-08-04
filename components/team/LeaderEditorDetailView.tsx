"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format, parseISO } from "date-fns";
import { ChevronLeft, Film, Timer, Users, Video } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { PageHeader } from "@/components/ui/PageHeader";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { VideoThumbnail } from "@/components/posts/VideoThumbnail";
import { WorkspacePeriodTabs } from "@/components/workspace/dashboard/WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "@/components/workspace/dashboard/WorkspaceOverviewTiles";
import { formatDurationMs } from "@/components/workspace/dashboard/format";
import { ReadOnlyPostDetail } from "@/components/posts/ReadOnlyPostDetail";
import {
  CompletedVideosSection,
  type CompletedPost,
} from "@/components/team/CompletedVideosSection";
// formatEditTimeLabel now lives inside CompletedVideosSection.
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";
import type { WorkspacePeriod } from "@/lib/workspace/period";

interface EditorVideo {
  id: string;
  description: string;
  editorState: string;
  scheduledAt: string;
  campaign: { id: string; name: string } | null;
  video: { id: string; thumbnailUrl: string | null } | null;
}

interface EditorStudent {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  inEditing: number;
  videos: EditorVideo[];
}

interface EditorHead {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  videosEdited: number;
  avgEditMs: number | null;
  assignedStudents: number;
  inEditingNow: number;
}

const STATE_LABEL: Record<string, string> = {
  NOT_STARTED: "Not started",
  IN_PROGRESS: "Editing",
  DONE: "Done",
};

function firstLine(text: string): string {
  const line = text.split("\n")[0]?.trim();
  return line || "(untitled)";
}

export interface LeaderEditorDetailViewProps {
  editorId: string;
  detailEndpoint: string;
  overviewHref: "/brand/team/editors" | "/community/team/editors";
}

export function LeaderEditorDetailView({
  editorId,
  detailEndpoint,
  overviewHref,
}: LeaderEditorDetailViewProps) {
  const [period, setPeriod] = useState<WorkspacePeriod>("30d");
  const [editor, setEditor] = useState<EditorHead | null>(null);
  const [students, setStudents] = useState<EditorStudent[]>([]);
  const [completedPosts, setCompletedPosts] = useState<CompletedPost[]>([]);
  const [selectedPost, setSelectedPost] = useState<ViewerPlannerPost | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${detailEndpoint}?period=${period}`);
      if (res.status === 404) throw new Error("Editor not found");
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const data = (await res.json()) as {
        editor?: EditorHead;
        students?: EditorStudent[];
        completedPosts?: CompletedPost[];
      };
      setEditor(data.editor ?? null);
      setStudents(data.students ?? []);
      setCompletedPosts(data.completedPosts ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, [detailEndpoint, period]);

  useEffect(() => {
    void load();
  }, [load]);

  const tiles = useMemo(() => {
    if (!editor) return [];
    return [
      { label: "Videos edited", value: editor.videosEdited, icon: Video },
      {
        label: "Avg edit time",
        value: formatDurationMs(editor.avgEditMs),
        icon: Timer,
      },
      { label: "In editing now", value: editor.inEditingNow, icon: Film },
      { label: "Assigned students", value: editor.assignedStudents, icon: Users },
    ];
  }, [editor]);

  if (error) {
    return (
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  if (loading && !editor) {
    return (
      <div className="relative flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  const label = editor?.name ?? editor?.email ?? "Editor";

  return (
    <div className="space-y-6">
      <div>
        <Link
          href={overviewHref}
          className="mb-2 inline-flex items-center gap-1 font-mono text-micro uppercase text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Editor overview
        </Link>
        <PageHeader
          title={label}
          description={
            editor?.name ? (
              <span className="font-mono text-mono-data">{editor.email}</span>
            ) : undefined
          }
          actions={<WorkspacePeriodTabs value={period} onChange={setPeriod} />}
        />
      </div>

      <WorkspaceOverviewTiles tiles={tiles} loading={loading} columns={4} />

      <div className="space-y-4">
        <h2 className="text-heading-2 text-themed">Assigned students</h2>
        {students.length === 0 ? (
          /* A quiet plate, not the display surface: the spec allows ONE poster
             moment per view, and this page already has a second empty section
             (Completed videos) that can render at the same time. */
          <div className="surface-card py-10 text-center text-body-sm text-themed-muted">
            No students assigned to this editor yet.
          </div>
        ) : (
          students.map((student) => (
            <div key={student.id} className="surface-card space-y-3 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar
                    name={student.name}
                    fallback={student.email}
                    src={student.image}
                    size={36}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-heading-3 text-themed">
                      {student.name ?? student.email}
                    </p>
                    {student.name && (
                      <p className="truncate font-mono text-mono-data text-themed-muted">
                        {student.email}
                      </p>
                    )}
                  </div>
                </div>
                <span className="font-mono text-micro nums uppercase text-themed-muted">
                  {student.inEditing} in editing
                </span>
              </div>
              {student.videos.length === 0 ? (
                <p className="text-body-sm text-themed-muted">
                  No videos in the editing queue.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
                  {student.videos.map((video) => (
                    <li key={video.id} className="flex items-start gap-3 py-3">
                      <div className="h-12 w-12 shrink-0 overflow-hidden border border-[var(--hairline)] bg-[var(--surface-secondary)]">
                        {video.video?.id ? (
                          <VideoThumbnail
                            videoId={video.video.id}
                            preloadedUrl={video.video.thumbnailUrl ?? undefined}
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center">
                            <Film className="h-4 w-4 text-themed-dim" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-body-sm font-medium text-themed">
                          {firstLine(video.description)}
                        </p>
                        <p className="mt-1 truncate font-mono text-mono-data text-themed-muted">
                          {video.campaign?.name ?? "No campaign"} ·{" "}
                          {format(parseISO(video.scheduledAt), "MMM d")} ·{" "}
                          {STATE_LABEL[video.editorState] ?? video.editorState}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))
        )}
      </div>

      {/* Completed videos drill-down (requirement G) — extracted for cohesion. */}
      <CompletedVideosSection posts={completedPosts} onSelect={setSelectedPost} />

      {/* Shared read-only detail (requirement B/G) — money-free, no mutations. */}
      <ReadOnlyPostDetail
        post={selectedPost}
        open={selectedPost !== null}
        onClose={() => setSelectedPost(null)}
      />
    </div>
  );
}
