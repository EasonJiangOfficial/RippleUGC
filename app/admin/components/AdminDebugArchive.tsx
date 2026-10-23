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
  RefreshCw,
} from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { StatCard } from "@/components/ui/StatCard";
import { DebugContextPill, type DebugRequestsData } from "./AdminUI";
import { AdminPlanBadge } from "./AdminPlanControl";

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
      <Card className="p-5">
        <h2 className="text-body-sm text-themed flex items-center gap-2">
          <Bug className="h-4 w-4" />
          Debug Request Archive
        </h2>
        <p className="text-xs text-themed-muted mt-1">
          Historical manual bug reports (read-only). New issues are captured automatically in the Feed.
        </p>
      </Card>

      {debugData && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <StatCard label="Total" value={debugData.summary.total} icon={Bug} />
          <StatCard label="Open" value={debugData.summary.open} icon={AlertTriangle} tone="danger" />
          <StatCard label="In Progress" value={debugData.summary.inProgress} icon={Clock} tone="warn" />
          <StatCard label="Resolved" value={debugData.summary.resolved} icon={CheckCircle2} tone="ok" />
          <StatCard label="Dismissed" value={debugData.summary.dismissed} icon={EyeOff} />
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
                ? "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                : "text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)]"
            }`}
          >
            {f === "" ? "All" : f === "IN_PROGRESS" ? "In Progress" : f.charAt(0) + f.slice(1).toLowerCase()}
          </button>
        ))}
        <button
          type="button"
          onClick={() => void load()}
          className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--color-primary)] text-xs font-medium"
        >
          <RefreshCw className="w-3 h-3" />
          Refresh
        </button>
      </div>

      {loading && !debugData ? (
        <div className="flex justify-center py-16">
          <RippleLoader variant="inline" />
        </div>
      ) : !debugData || debugData.requests.length === 0 ? (
        <div className="text-center py-16 text-themed-muted text-sm">No archived debug requests.</div>
      ) : (
        <div className="space-y-3">
          {debugData.requests.map((dr) => {
            const isExpanded = expandedDebugId === dr.id;
            const statusColors: Record<string, string> = {
              OPEN: "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)]",
              IN_PROGRESS: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]",
              RESOLVED: "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]",
              DISMISSED: "bg-[var(--surface-hover)] text-themed-muted border-themed",
            };
            return (
              <Card key={dr.id} className="overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExpandedDebugId(isExpanded ? null : dr.id)}
                  className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-[var(--surface-hover)]"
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
                      {/* A FOURTH plan pill lived here, rendered through the
                          neutral DebugContextPill — so every tier looked
                          identical. It routes through the one shared badge now,
                          like the other three. */}
                      <DebugContextPill
                        label="Plan"
                        value={<AdminPlanBadge plan={dr.userPlan} />}
                      />
                      <DebugContextPill label="Occurred" value={new Date(dr.occurredAt).toLocaleString()} />
                    </div>
                    {dr.adminNote && (
                      <p className="text-xs text-themed-muted">Admin note: {dr.adminNote}</p>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </motion.div>
  );
}
