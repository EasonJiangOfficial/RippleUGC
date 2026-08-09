"use client";

/**
 * VaDashboardView — the VA's own workspace home: their SHIFT and their assigned
 * creators.
 *
 * TOMBSTONE (2026-08-08): this was a warmup dashboard. It rendered
 * "Warmups done" / "Today x/y" / "Completion rate" tiles, a warmup-completion
 * trend chart, a per-creator warmup breakdown, a "Today's queue" bar chart
 * linking to `/va/warmup`, and a warmup activity feed — all fed by
 * `GET /api/va/dashboard` (`lib/va/dashboard.ts`) with a
 * `GET /api/va/performance` (`lib/va/analytics.ts`) fallback. Every one of those
 * read the `WarmupTask` table. The in-app warmup product was deleted, so the
 * warmup surfaces went with it and what remains is the part that was never
 * warmup: the shift editor and the assigned-creator grid, both fed by
 * `GET /api/va/creators`.
 */
import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { CalendarClock, Link2, Users } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { PageHeader } from "@/components/ui/PageHeader";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { VaShiftCard } from "./VaShiftCard";
import { greeting } from "./format";

interface VaAccount {
  id: string;
}

interface VaCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  accounts: VaAccount[];
  upcomingCount: number;
}

export interface VaDashboardViewProps {
  initialCreators?: VaCreator[] | null;
}

export function VaDashboardView({ initialCreators = null }: VaDashboardViewProps) {
  const { data: session } = useSession();
  const [creators, setCreators] = useState<VaCreator[] | null>(initialCreators);
  const [loading, setLoading] = useState(!initialCreators);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/va/creators");
      if (!res.ok) throw new Error(`Failed to load creators (${res.status})`);
      const data = (await res.json()) as { creators?: VaCreator[] };
      setCreators(data.creators ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialCreators) return;
    void load();
  }, [load, initialCreators]);

  const displayName = session?.user?.name ?? "VA";

  if (error) {
    return (
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  if (loading && !creators) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const people = (creators ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    email: c.email,
    image: c.image,
    href: `/va/${c.id}`,
    stats: [
      { label: "connected accounts", value: c.accounts.length, icon: Link2 },
      { label: "upcoming posts", value: c.upcomingCount, icon: CalendarClock },
    ],
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${greeting()}, ${displayName.split(" ")[0]}`}
        description="Your shift and the creators assigned to you."
      />

      <VaShiftCard />

      <div>
        <h2 className="mb-4 text-heading-2 text-themed">Your creators</h2>
        <AssignedPersonGrid
          people={people}
          emptyIcon={<Users className="h-6 w-6" />}
          emptyTitle="No creators assigned yet"
          emptyDescription="Once a creator is assigned to you, they'll show up here."
        />
      </div>
    </div>
  );
}
