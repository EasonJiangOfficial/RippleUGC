"use client";

import { useEffect, useMemo, useState } from "react";
import { CalendarClock, Flame, Users } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { PerformanceStrip } from "@/components/workspace/PerformanceStrip";

interface VaCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  upcomingCount: number;
  accounts: { autoWarmup: boolean }[];
}

interface VaSelfPerformance {
  warmupCompleted: number;
  warmupTodayTotal: number;
  warmupTodayDone: number;
  assignedCreators: number;
}

export default function VaDashboardPage() {
  const [creators, setCreators] = useState<VaCreator[] | null>(null);
  const [performance, setPerformance] = useState<VaSelfPerformance | null>(null);
  const [perfLoading, setPerfLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/va/creators").then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load (${res.status})`);
        return res.json();
      }),
      fetch("/api/va/performance?period=30d").then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load stats (${res.status})`);
        return res.json();
      }),
    ])
      .then(([creatorsBody, perfBody]) => {
        if (!active) return;
        setCreators(creatorsBody.creators ?? []);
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
    return (creators ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      image: c.image,
      href: `/va/${c.id}`,
      accentColor: "#f59e0b",
      stats: [
        { label: "upcoming posts", value: c.upcomingCount, icon: CalendarClock },
        {
          label: "auto-warmup accounts",
          value: c.accounts.filter((a) => a.autoWarmup).length,
          icon: Flame,
        },
      ],
    }));
  }, [creators]);

  if (error) {
    return <p className="text-sm text-[var(--color-danger)]">{error}</p>;
  }

  if (creators === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const perf = performance ?? {
    warmupCompleted: 0,
    warmupTodayTotal: 0,
    warmupTodayDone: 0,
    assignedCreators: creators.length,
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Your creators</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          Manage posting and warmup for the creators assigned to you.
        </p>
      </div>

      <PerformanceStrip
        loading={perfLoading}
        stats={[
          { label: "Assigned creators", value: perf.assignedCreators, icon: Users },
          {
            label: "Warmups done (30d)",
            value: perf.warmupCompleted,
            icon: Flame,
            colorClass: "text-[var(--color-warning)]",
          },
          { label: "Today total", value: perf.warmupTodayTotal, icon: CalendarClock },
          {
            label: "Today done",
            value: perf.warmupTodayDone,
            icon: Flame,
            colorClass: "text-[var(--color-warning)]",
          },
        ]}
      />

      <AssignedPersonGrid
        people={people}
        emptyIcon={<Users className="h-8 w-8 text-[var(--glass-text-dim)]" />}
        emptyTitle="No creators assigned yet"
        emptyDescription="Once a creator is assigned to you, they show up here."
      />
    </div>
  );
}
