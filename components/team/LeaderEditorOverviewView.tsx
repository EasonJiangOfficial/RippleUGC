"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Film, Timer, Users, Video } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { WorkspacePeriodTabs } from "@/components/workspace/dashboard/WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "@/components/workspace/dashboard/WorkspaceOverviewTiles";
import { formatDurationMs } from "@/components/workspace/dashboard/format";
import type { WorkspacePeriod } from "@/lib/workspace/period";

interface EditorRow {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  videosEdited: number;
  avgEditMs: number | null;
  assignedStudents: number;
  inEditingNow: number;
}

export interface LeaderEditorOverviewViewProps {
  overviewEndpoint: string;
  pageBase: "/brand/team/editors" | "/community/team/editors";
  teamHref: "/brand/team" | "/community/team";
}

export function LeaderEditorOverviewView({
  overviewEndpoint,
  pageBase,
  teamHref,
}: LeaderEditorOverviewViewProps) {
  const [period, setPeriod] = useState<WorkspacePeriod>("30d");
  const [editors, setEditors] = useState<EditorRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${overviewEndpoint}?period=${period}`);
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const data = (await res.json()) as { editors?: EditorRow[] };
      setEditors(data.editors ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, [overviewEndpoint, period]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = useMemo(() => {
    const rows = editors ?? [];
    return {
      editors: rows.length,
      inEditing: rows.reduce((n, r) => n + r.inEditingNow, 0),
      edited: rows.reduce((n, r) => n + r.videosEdited, 0),
      students: rows.reduce((n, r) => n + r.assignedStudents, 0),
    };
  }, [editors]);

  const tiles = useMemo(
    () => [
      { label: "Editors", value: totals.editors, icon: Users },
      { label: "In editing now", value: totals.inEditing, icon: Film },
      { label: "Videos edited", value: totals.edited, icon: Video },
      { label: "Assigned students", value: totals.students, icon: Users },
    ],
    [totals],
  );

  const people = useMemo(
    () =>
      (editors ?? []).map((e) => ({
        id: e.userId,
        name: e.name,
        email: e.email,
        image: e.image,
        href: `${pageBase}/${e.userId}`,
        accentColor: "var(--color-primary)",
        stats: [
          { label: "in editing", value: e.inEditingNow, icon: Film },
          { label: "edited", value: e.videosEdited, icon: Video },
          {
            label: "avg edit",
            value: formatDurationMs(e.avgEditMs),
            icon: Timer,
          },
        ],
      })),
    [editors, pageBase],
  );

  if (error) {
    return (
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="mb-2 font-mono text-micro uppercase text-themed-muted">
          <Link
            href={teamHref}
            className="text-[var(--color-primary)] hover:underline"
          >
            Team
          </Link>
          {" / "}
          <span className="text-themed">Editor overview</span>
        </p>
        <PageHeader
          title="Editor overview"
          description="See what each editor is working on across your students."
          actions={<WorkspacePeriodTabs value={period} onChange={setPeriod} />}
        />
      </div>

      <WorkspaceOverviewTiles tiles={tiles} loading={loading} columns={4} />

      {loading && !editors ? (
        <div className="relative flex min-h-[30vh] items-center justify-center">
          <RippleLoader variant="drop" className="absolute" />
        </div>
      ) : (
        <AssignedPersonGrid
          people={people}
          emptyIcon={<Users className="h-8 w-8 text-themed-dim" />}
          emptyTitle="No editors yet"
          emptyDescription="Invite editors on the Team page and assign students to them."
        />
      )}
    </div>
  );
}
