"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Film, Timer, Users, Video } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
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
  /**
   * True on the unified Team page's Editors tab, which already names the subject.
   * Drops ONLY the breadcrumb + <h1> + subtitle: the breadcrumb's "Team" crumb
   * would link to the page it is already on, and the <h1> would be the second
   * one on that page. Period tabs, tiles and the person grid are unaffected.
   * Defaults to false so standalone callers are unchanged.
   */
  hideHeader?: boolean;
}

export function LeaderEditorOverviewView({
  overviewEndpoint,
  pageBase,
  teamHref,
  hideHeader = false,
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
        accentColor: "#6366f1",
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
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
    );
  }

  return (
    <div className="space-y-6">
      <div
        className="flex flex-wrap items-center justify-between gap-4"
      >
        {hideHeader && (
          <h2 className="text-sm font-semibold text-themed">Editor activity</h2>
        )}
        {!hideHeader && (
          <div>
            <p className="text-xs text-[var(--glass-text-muted)]">
              <Link href={teamHref} className="hover:underline">
                Team
              </Link>
              {" / "}
              <span className="text-themed">Editor overview</span>
            </p>
            <h1 className="mt-1 text-2xl font-bold text-themed">
              Editor overview
            </h1>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              See what each editor is working on across your students.
            </p>
          </div>
        )}
        <WorkspacePeriodTabs value={period} onChange={setPeriod} />
      </div>

      <WorkspaceOverviewTiles tiles={tiles} loading={loading} columns={4} />

      {loading && !editors ? (
        <div className="flex min-h-[30vh] items-center justify-center">
          <Spinner />
        </div>
      ) : (
        <AssignedPersonGrid
          people={people}
          emptyIcon={<Users className="h-8 w-8 text-[var(--glass-text-dim)]" />}
          emptyTitle="No editors yet"
          emptyDescription="Invite editors on the Roster tab, then assign students to them below."
        />
      )}
    </div>
  );
}
