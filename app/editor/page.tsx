"use client";

/**
 * Editor workspace dashboard — assigned students as a card grid with a compact
 * performance strip. Click through to /editor/[creatorId] for the per-student
 * editing workflow. MONEY-FREE by construction.
 */
import { useEffect, useMemo, useState } from "react";
import { Film, Timer, Users, Video } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { GlassCard } from "@/components/ui/GlassCard";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { PerformanceStrip } from "@/components/workspace/PerformanceStrip";

interface EditorStudent {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  videos: { id: string }[];
}

interface EditorSelfPerformance {
  videosEdited: number;
  avgEditMs: number | null;
  inEditingNow: number;
  assignedStudents: number;
}

function formatAvgEditMs(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export default function EditorDashboardPage() {
  const [students, setStudents] = useState<EditorStudent[] | null>(null);
  const [performance, setPerformance] = useState<EditorSelfPerformance | null>(null);
  const [perfLoading, setPerfLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/editor/videos").then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load (${res.status})`);
        return res.json();
      }),
      fetch("/api/editor/performance?period=30d").then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load performance (${res.status})`);
        return res.json();
      }),
    ])
      .then(([videosData, perfData]) => {
        if (!active) return;
        setStudents(videosData.students ?? []);
        setPerformance(perfData.performance ?? null);
      })
      .catch((e) => {
        if (active) setError(e.message ?? "Something went wrong");
      })
      .finally(() => {
        if (active) setPerfLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const people = useMemo(
    () =>
      (students ?? []).map((s) => ({
        id: s.id,
        name: s.name,
        email: s.email,
        image: s.image,
        href: `/editor/${s.id}`,
        accentColor: "#6366f1",
        stats: [
          {
            label: "in editing",
            value: s.videos.length,
            icon: Film,
          },
        ],
      })),
    [students],
  );

  const perfStats = useMemo(() => {
    const p = performance;
    return [
      {
        label: "Videos edited (30d)",
        value: p?.videosEdited ?? 0,
        icon: Video,
      },
      {
        label: "Avg edit time",
        value: formatAvgEditMs(p?.avgEditMs ?? null),
        icon: Timer,
      },
      {
        label: "In editing now",
        value: p?.inEditingNow ?? 0,
        icon: Film,
      },
      {
        label: "Assigned students",
        value: p?.assignedStudents ?? 0,
        icon: Users,
      },
    ];
  }, [performance]);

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
          Open a student to work their editing queue. Send videos back for
          feedback when ready.
        </p>
      </div>

      <PerformanceStrip stats={perfStats} loading={perfLoading} />

      <AssignedPersonGrid
        people={people}
        emptyIcon={<Users className="h-8 w-8 text-[var(--glass-text-dim)]" />}
        emptyTitle="No students assigned yet"
        emptyDescription="Once your community assigns a student to you, they show up here."
      />
    </div>
  );
}
