"use client";

/**
 * /va/today — the VA's posting RUNSHEET, promoted to the VA home
 * (ultra-workflow-v2.md §3 Phase 2 / §4a). A List (default) ↔ Agenda toggle
 * over the SAME per-post warmup tasks, a "next task up" hero with countdown,
 * lunch divider, and a red tight-spacing badge.
 *
 * Data: GET /api/va/today (assignment-scoped server-side; MONEY-FREE). Claim /
 * done mutate via the RunsheetTaskRow → /api/va/warmup-task/[id]/{claim,complete}.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, Flame, List as ListIcon } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { VaRunsheetHero } from "@/components/va/VaRunsheetHero";
import { VaRunsheetList } from "@/components/va/VaRunsheetList";
import { VaRunsheetAgenda } from "@/components/va/VaRunsheetAgenda";
import { VaCalendarSubscribeCard } from "@/components/va/VaCalendarSubscribeCard";
import type { RunsheetRow, VaRunsheet } from "@/lib/va/runsheet";

type View = "list" | "agenda";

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
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
    );
  }

  if (runsheet === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="inline" label="Loading" size={28} />
      </div>
    );
  }

  const hasTasks = runsheet.rows.length > 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-heading-3 text-themed">
          <Flame className="h-6 w-6 text-themed-dim" />
          Today&apos;s runsheet
        </h1>
        {hasTasks && (
          <div className="inline-flex overflow-hidden rounded-lg border border-[var(--glass-border)]">
            <button
              type="button"
              onClick={() => setView("list")}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
                view === "list"
                  ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                  : "text-[var(--glass-text-muted)] hover:text-themed"
              }`}
            >
              <ListIcon className="h-3.5 w-3.5" />
              List
            </button>
            <button
              type="button"
              onClick={() => setView("agenda")}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
                view === "agenda"
                  ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                  : "text-[var(--glass-text-muted)] hover:text-themed"
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5" />
              Agenda
            </button>
          </div>
        )}
      </div>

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
        <GlassCard className="flex flex-col items-center gap-3 py-12 text-center">
          <Flame className="h-8 w-8 text-[var(--glass-text-dim)]" />
          <div>
            <p className="text-base font-semibold text-themed">
              Nothing scheduled today
            </p>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              Once a brand-approved video takes a posting slot, its warmup tasks
              show up here with the exact profile to open.
            </p>
          </div>
        </GlassCard>
      )}

      <VaCalendarSubscribeCard />
    </div>
  );
}
