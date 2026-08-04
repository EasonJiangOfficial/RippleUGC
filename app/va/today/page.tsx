"use client";

/**
 * /va/today — the VA's posting RUNSHEET, promoted to the VA home
 * (ultra-workflow-v2.md §3 Phase 2 / §4a). A List (default) ↔ Agenda toggle
 * over the SAME per-post warmup tasks, a "next task up" hero with countdown,
 * lunch divider, and a tight-spacing badge.
 *
 * Data: GET /api/va/today (assignment-scoped server-side; MONEY-FREE). Claim /
 * done mutate via the RunsheetTaskRow → /api/va/warmup-task/[id]/{claim,complete}.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Flame } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Spinner } from "@/components/ui/Spinner";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { VaRunsheetHero } from "@/components/va/VaRunsheetHero";
import { VaRunsheetList } from "@/components/va/VaRunsheetList";
import { VaRunsheetAgenda } from "@/components/va/VaRunsheetAgenda";
import { VaCalendarSubscribeCard } from "@/components/va/VaCalendarSubscribeCard";
import type { RunsheetRow, VaRunsheet } from "@/lib/va/runsheet";

type View = "list" | "agenda";

const VIEWS: readonly TabItem<View>[] = [
  { id: "list", label: "List" },
  { id: "agenda", label: "Agenda" },
];

function nextPendingTask(runsheet: VaRunsheet): RunsheetRow | null {
  const pending = runsheet.rows
    .filter((r) => r.status === "PENDING")
    .sort(
      (a, b) =>
        new Date(a.windowStart).getTime() - new Date(b.windowStart).getTime(),
    );
  return pending[0] ?? null;
}

export default function VaTodayPage() {
  const [runsheet, setRunsheet] = useState<VaRunsheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("list");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/va/today");
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const data = (await res.json()) as VaRunsheet;
      setRunsheet(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const nextTask = useMemo(
    () => (runsheet ? nextPendingTask(runsheet) : null),
    [runsheet],
  );

  if (error) {
    return (
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  if (runsheet === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const hasTasks = runsheet.rows.length > 0;

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Flame}
        title="Today's runsheet"
        actions={
          hasTasks ? (
            <Tabs
              items={VIEWS}
              value={view}
              onChange={setView}
              variant="segmented"
              label="Runsheet view"
            />
          ) : undefined
        }
      />

      {hasTasks ? (
        <>
          <VaRunsheetHero task={nextTask} timezone={runsheet.timezone} />
          {view === "list" ? (
            <VaRunsheetList runsheet={runsheet} onChanged={load} />
          ) : (
            <VaRunsheetAgenda runsheet={runsheet} />
          )}
        </>
      ) : (
        <EmptyState
          icon={Flame}
          title="Nothing scheduled today"
          description="Once a brand-approved video takes a posting slot, its warmup tasks show up here with the exact profile to open."
        />
      )}

      <VaCalendarSubscribeCard />
    </div>
  );
}
