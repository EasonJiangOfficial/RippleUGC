"use client";

/**
 * Read-only archive of historical DebugRequest rows (#181).
 * Shown as a sub-view inside System Health — no status mutations.
 */
import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  Bug,
  CheckCircle2,
  ChevronDown,
  Clock,
  EyeOff,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { StatCard, DebugContextPill, type DebugRequestsData } from "./AdminUI";

export default function AdminDebugArchive() {
  const [debugData, setDebugData] = useState<DebugRequestsData | null>(null);
  const [debugFilter, setDebugFilter] = useState("");
  const [debugPage, setDebugPage] = useState(1);
  const [expandedDebugId, setExpandedDebugId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (filter?: string, page?: number) => {
    setLoading(true);
    try {
      const f = filter ?? debugFilter;
      const p = page ?? debugPage;
      const params = new URLSearchParams({ page: String(p), limit: "50" });
      if (f) params.set("status", f);
      const res = await fetch(`/api/admin/debug-requests?${params}`);
      if (res.ok) setDebugData(await res.json());
    } finally {
      setLoading(false);
    }
  }, [debugFilter, debugPage]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-4"
    >
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
        <h2 className="text-base font-semibold text-themed flex items-center gap-2">
          <Bug className="h-4 w-4" />
          Debug Request Archive
        </h2>
        <p className="text-xs text-themed-muted mt-1">
          Historical manual bug reports (read-only). New issues are captured automatically in the Feed.
        </p>
      </div>

      {debugData && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <StatCard label="Total" value={debugData.summary.total} icon={Bug} color="primary" />
          <StatCard label="Open" value={debugData.summary.open} icon={AlertTriangle} color="red" />
          <StatCard label="In Progress" value={debugData.summary.inProgress} icon={Clock} color="amber" />
          <StatCard label="Resolved" value={debugData.summary.resolved} icon={CheckCircle2} color="green" />
          <StatCard label="Dismissed" value={debugData.summary.dismissed} icon={EyeOff} color="blue" />
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        {["", "OPEN", "IN_PROGRESS", "RESOLVED", "DISMISSED"].map((f) => (
          <button
            key={f || "all"}
            type="button"
            onClick={() => {
              setDebugFilter(f);
              setDebugPage(1);
              void load(f, 1);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              debugFilter === f
                ? "bg-blue-600/20 text-blue-400"
                : "text-themed-muted hover:text-themed hover:bg-white/5"
            }`}
          >
            {f === "" ? "All" : f === "IN_PROGRESS" ? "In Progress" : f.charAt(0) + f.slice(1).toLowerCase()}
          </button>
        ))}
        <button
          type="button"
          onClick={() => void load()}
          className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 text-xs font-medium"
        >
          <RefreshCw className="w-3 h-3" />
          Refresh
        </button>
      </div>

      {loading && !debugData ? (
        <div className="flex justify-center py-16">
          <Loader2 className="w-6 h-6 animate-spin text-themed/40" />
        </div>
      ) : !debugData || debugData.requests.length === 0 ? (
        <div className="text-center py-16 text-themed-muted text-sm">No archived debug requests.</div>
      ) : (
        <div className="space-y-3">
          {debugData.requests.map((dr) => {
            const isExpanded = expandedDebugId === dr.id;
            const statusColors: Record<string, string> = {
              OPEN: "bg-red-500/15 text-red-400 border-red-500/30",
              IN_PROGRESS: "bg-amber-500/15 text-amber-400 border-amber-500/30",
              RESOLVED: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
              DISMISSED: "bg-zinc-500/15 text-themed-muted border-zinc-500/30",
            };
            return (
              <GlassCard key={dr.id} className="!p-0 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExpandedDebugId(isExpanded ? null : dr.id)}
                  className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
                >
                  <ChevronDown className={`w-4 h-4 shrink-0 transition-transform ${isExpanded ? "rotate-180" : ""}`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-themed truncate">{dr.errorMessage}</p>
                    <p className="text-xs text-themed-dim mt-1">{dr.userEmail}</p>
                  </div>
                  <span className={`shrink-0 px-2 py-1 rounded-lg border text-xs ${statusColors[dr.status] ?? ""}`}>
                    {dr.status}
                  </span>
                </button>
                {isExpanded && (
                  <div className="border-t border-themed px-4 py-4 space-y-3">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                      <DebugContextPill label="User" value={dr.userName ?? dr.userEmail} />
                      <DebugContextPill label="Plan" value={dr.userPlan} />
                      <DebugContextPill label="Occurred" value={new Date(dr.occurredAt).toLocaleString()} />
                    </div>
                    {dr.adminNote && (
                      <p className="text-xs text-themed-muted">Admin note: {dr.adminNote}</p>
                    )}
                  </div>
                )}
              </GlassCard>
            );
          })}
        </div>
      )}
    </motion.div>
  );
}
