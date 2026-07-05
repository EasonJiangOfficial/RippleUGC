"use client";

/**
 * VA workspace dashboard — assigned creators as a card grid with a compact
 * performance strip. Click through to /va/[creatorId] for per-creator warmup.
 * MONEY-FREE by construction.
 */
import { useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  Flame,
  Link2,
  Users,
} from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { GlassCard } from "@/components/ui/GlassCard";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { PerformanceStrip } from "@/components/workspace/PerformanceStrip";

interface VaAccount {
  id: string;
  autoWarmup: boolean;
  cookieLinked: boolean;
}

interface VaCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  accounts: VaAccount[];
  upcomingPosts: unknown[];
  upcomingCount: number;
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
        if (!res.ok) throw new Error(`Failed to load performance (${res.status})`);
        return res.json();
      }),
    ])
      .then(([creatorsData, perfData]) => {
        if (!active) return;
        setCreators(creatorsData.creators ?? []);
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
      (creators ?? []).map((c) => {
        const warmupOn = c.accounts.filter((a) => a.autoWarmup).length;
        const linked = c.accounts.filter((a) => a.cookieLinked).length;
        return {
          id: c.id,
          name: c.name,
          email: c.email,
          image: c.image,
          href: `/va/${c.id}`,
          accentColor: "#f59e0b",
          stats: [
            {
              label: "connected accounts",
              value: c.accounts.length,
              icon: Link2,
            },
            {
              label: "upcoming posts",
              value: c.upcomingCount,
              icon: CalendarClock,
            },
            ...(warmupOn > 0
              ? [
                  {
                    label: "on auto-warmup",
                    value: warmupOn,
                    icon: Flame,
                  },
                ]
              : []),
            ...(linked < c.accounts.length && c.accounts.length > 0
              ? [
                  {
                    label: "need cookie link",
                    value: c.accounts.length - linked,
                    icon: Link2,
                  },
                ]
              : []),
          ],
        };
      }),
    [creators],
  );

  const perfStats = useMemo(() => {
    const p = performance;
    const todayTotal = p?.warmupTodayTotal ?? 0;
    const todayDone = p?.warmupTodayDone ?? 0;
    return [
      {
        label: "Warmups done (30d)",
        value: p?.warmupCompleted ?? 0,
        icon: Flame,
        colorClass: "text-[var(--color-warning)]",
      },
      {
        label: "Today",
        value: todayTotal > 0 ? `${todayDone}/${todayTotal}` : "—",
        icon: Flame,
        colorClass: "text-[var(--color-warning)]",
      },
      {
        label: "Assigned creators",
        value: p?.assignedCreators ?? 0,
        icon: Users,
      },
      {
        label: "Upcoming posts",
        value: (creators ?? []).reduce((n, c) => n + c.upcomingCount, 0),
        icon: CalendarClock,
      },
    ];
  }, [performance, creators]);

  if (error) {
    return (
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
    );
  }

  if (creators === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-themed">Your creators</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          Open a creator to run today&apos;s warmup tasks or review their schedule.
        </p>
      </div>

      <PerformanceStrip stats={perfStats} loading={perfLoading} />

      <AssignedPersonGrid
        people={people}
        emptyIcon={<Users className="h-8 w-8 text-[var(--glass-text-dim)]" />}
        emptyTitle="No creators assigned yet"
        emptyDescription="Once a creator is assigned to you, they'll show up here."
      />
    </div>
  );
}
