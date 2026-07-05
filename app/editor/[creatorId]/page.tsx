"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";

interface StudentHead {
  id: string;
  name: string | null;
  email: string;
}

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

export default function EditorStudentPlannerPage() {
  const params = useParams<{ creatorId: string }>();
  const creatorId = params?.creatorId;
  const [student, setStudent] = useState<StudentHead | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!creatorId) return;
    try {
      const res = await fetch(`/api/editor/creators/${creatorId}/videos`);
      if (res.status === 404) {
        throw new Error("This student isn't assigned to you.");
      }
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const json = (await res.json()) as { student: StudentHead };
      setStudent(json.student);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, [creatorId]);

  useEffect(() => {
    void load();
  }, [load]);

  const plannerEndpoint = useMemo(
    () =>
      creatorId
        ? `/api/editor/planner?creatorId=${encodeURIComponent(creatorId)}`
        : "/api/editor/planner",
    [creatorId],
  );

  if (error) {
    return (
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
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

      <PlannerViewerBoard
        dataEndpoint={plannerEndpoint}
        viewerRole="EDITOR"
      />
    </div>
  );
}
