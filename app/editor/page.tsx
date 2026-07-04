"use client";

import { useEffect, useMemo, useState } from "react";
import { Film, Layers, Users } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { PerformanceStrip } from "@/components/workspace/PerformanceStrip";

type EditorState = "NOT_STARTED" | "IN_PROGRESS" | "DONE";

interface EditorVideo {
  id: string;
  editorState: EditorState;
}

interface EditorStudent {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  videos: EditorVideo[];
}

interface EditorSelfPerformance {
  videosEdited: number;
  avgEditMs: number | null;
  inProgress: number;
  assignedStudents: number;
}

function formatAvgEdit(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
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
        if (!res.ok) throw new Error(`Failed to load students (${res.status})`);
        return res.json();
      }),
      fetch("/api/editor/performance?period=30d").then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load stats (${res.status})`);
        return res.json();
      }),
    ])
      .then(([videosBody, perfBody]) => {
        if (!active) return;
        setStudents(videosBody.students ?? []);
        setPerformance(perfBody.performance ?? null);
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

  const people = useMemo(() => {
    return (students ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      email: s.email,
      image: s.image,
      href: `/editor/${s.id}`,
      accentColor: "#6366f1",
      stats: [
        { label: "in editing", value: s.videos.length, icon: Film },
        {
          label: "active edits",
          value: s.videos.filter((v) => v.editorState === "IN_PROGRESS").length,
          icon: Layers,
        },
      ],
    }));
  }, [students]);

  if (error) {
    return <p className="text-sm text-[var(--color-danger)]">{error}</p>;
  }

  if (students === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const perf = performance ?? {
    videosEdited: 0,
    avgEditMs: null,
    inProgress: 0,
    assignedStudents: students.length,
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Your students</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          Open a student to work through their editing queue.
        </p>
      </div>

      <PerformanceStrip
        loading={perfLoading}
        stats={[
          { label: "Assigned students", value: perf.assignedStudents, icon: Users },
          { label: "Videos edited (30d)", value: perf.videosEdited, icon: Film },
          { label: "In progress", value: perf.inProgress, icon: Layers },
          {
            label: "Avg edit time",
            value: formatAvgEdit(perf.avgEditMs),
            icon: Layers,
          },
        ]}
      />

      <AssignedPersonGrid
        people={people}
        emptyIcon={<Users className="h-8 w-8 text-[var(--glass-text-dim)]" />}
        emptyTitle="No students assigned yet"
        emptyDescription="Once your community assigns a student to you, they show up here."
      />
    </div>
  );
}
