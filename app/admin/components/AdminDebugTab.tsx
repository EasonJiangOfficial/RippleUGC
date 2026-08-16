"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Bug,
  Clock,
  ExternalLink,
  ChevronDown,
  EyeOff,
} from "lucide-react";
import { StatCard, DebugContextPill, type DebugRequestsData } from "./AdminUI";

// ─── Props ──────────────────────────────────────────────────────────────────

interface AdminDebugTabProps {
  debugData: DebugRequestsData | null;
  onLoadDebugRequests: (filter?: string, page?: number) => void;
  onUpdateDebugRequest: (id: string, update: { status?: string; adminNote?: string }) => void;
  updatingDebugId: string | null;
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function AdminDebugTab({
  debugData,
  onLoadDebugRequests,
  onUpdateDebugRequest,
  updatingDebugId,
}: AdminDebugTabProps) {
  const [debugFilter, setDebugFilter] = useState<string>("");
  const [debugPage, setDebugPage] = useState(1);
  const [expandedDebugId, setExpandedDebugId] = useState<string | null>(null);

  return (
    <motion.div
      key="debug"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {/* Summary cards */}
      {debugData && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <StatCard label="Total" value={debugData.summary.total} icon={Bug} color="primary" />
          <StatCard label="Open" value={debugData.summary.open} icon={AlertTriangle} color="red" />
          <StatCard label="In Progress" value={debugData.summary.inProgress} icon={Clock} color="amber" />
          <StatCard label="Resolved" value={debugData.summary.resolved} icon={CheckCircle2} color="green" />
          <StatCard label="Dismissed" value={debugData.summary.dismissed} icon={EyeOff} color="blue" />
        </div>
      )}

      {/* Filter bar */}
      <div className="flex items-center gap-2">
        {["", "OPEN", "IN_PROGRESS", "RESOLVED", "DISMISSED"].map((f) => (
          <button
            key={f}
            onClick={() => { setDebugFilter(f); setDebugPage(1); onLoadDebugRequests(f, 1); }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              debugFilter === f
                ? "bg-blue-600/20 text-blue-400"
                : "text-themed-muted hover:text-themed hover:bg-black/5 dark:hover:bg-white/5"
            }`}
          >
            {f === "" ? "All" : f === "IN_PROGRESS" ? "In Progress" : f.charAt(0) + f.slice(1).toLowerCase()}
          </button>
        ))}
        <button
          onClick={() => onLoadDebugRequests()}
          className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 text-xs font-medium transition-colors"
        >
          <RefreshCw className="w-3 h-3" />
          Refresh
        </button>
      </div>

      {/* Request list */}
      {!debugData ? (
        <div className="text-center py-20 text-themed-muted">Loading debug requests...</div>
      ) : debugData.requests.length === 0 ? (
        <div className="text-center py-20">
          <Bug className="w-10 h-10 text-themed-dim mx-auto mb-3" />
          <p className="text-themed-muted">No debug requests found</p>
        </div>
      ) : (
        <div className="space-y-3">
          {debugData.requests.map((dr) => {
            const isExpanded = expandedDebugId === dr.id;
            const isUpdating = updatingDebugId === dr.id;
            const statusColors: Record<string, string> = {
              OPEN: "bg-red-500/15 text-red-400 border-red-500/30",
              IN_PROGRESS: "bg-amber-500/15 text-amber-400 border-amber-500/30",
              RESOLVED: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
              DISMISSED: "bg-zinc-500/15 text-themed-muted border-zinc-500/30",
            };

            return (
              <div key={dr.id} className="rounded-xl border border-themed bg-[var(--surface)] !p-0 overflow-hidden">
                {/* Header row */}
                <button
                  onClick={() => setExpandedDebugId(isExpanded ? null : dr.id)}
                  className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors"
                >
                  <ChevronDown className={`w-4 h-4 text-themed-dim shrink-0 transition-transform ${isExpanded ? "rotate-180" : ""}`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-themed truncate">{dr.errorMessage}</p>
                    <div className="flex items-center gap-3 mt-1 text-xs text-themed-dim">
                      <span>{dr.userEmail}</span>
                      <span>{new Date(dr.occurredAt).toLocaleString()}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${dr.userPlan === "PRO" ? "bg-amber-500/20 text-amber-300" : "bg-zinc-500/20 text-themed-muted"}`}>
                        {dr.userPlan}
                      </span>
                    </div>
                  </div>
                  <span className={`shrink-0 px-2 py-1 rounded-lg border text-xs font-medium ${statusColors[dr.status] ?? ""}`}>
                    {dr.status === "IN_PROGRESS" ? "In Progress" : dr.status.charAt(0) + dr.status.slice(1).toLowerCase()}
                  </span>
                </button>

                {/* Expanded details */}
                {isExpanded && (
                  <div className="border-t border-themed px-4 py-4 space-y-4">
                    <div className="rounded-lg bg-red-500/5 border border-red-500/15 p-3">
                      <span className="block text-[10px] font-medium text-red-400/80 uppercase mb-1">Error Message</span>
                      <p className="text-sm text-themed break-all">{dr.errorMessage}</p>
                    </div>

                    {dr.userNote && (
                      <div className="rounded-lg bg-blue-500/5 border border-blue-500/15 p-3">
                        <span className="block text-[10px] font-medium text-blue-400/80 uppercase mb-1">User Description</span>
                        <p className="text-sm text-themed">{dr.userNote}</p>
                      </div>
                    )}

                    <div>
                      <span className="block text-[10px] font-medium text-themed-dim uppercase mb-2">User Context</span>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                        <DebugContextPill label="User" value={dr.userName ?? dr.userEmail} />
                        <DebugContextPill label="Plan" value={dr.userPlan} />
                        <DebugContextPill label="Account Age" value={`${dr.accountAge}d`} />
                        <DebugContextPill label="Posts" value={String(dr.totalPosts)} />
                        <DebugContextPill label="Videos" value={String(dr.totalVideos)} />
                        <DebugContextPill label="Accounts" value={String(dr.connectedAccounts)} />
                        <DebugContextPill label="Campaigns" value={String(dr.totalCampaigns)} />
                        <DebugContextPill label="Occurred" value={new Date(dr.occurredAt).toLocaleString()} />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2">
                      <div className="flex items-center gap-2 text-xs text-themed-dim">
                        <ExternalLink className="w-3 h-3 shrink-0" />
                        <span className="truncate">{dr.pageUrl}</span>
                      </div>
                      {dr.userAgent && (
                        <div className="text-xs text-themed-dim truncate">{dr.userAgent}</div>
                      )}
                    </div>

                    {Array.isArray(dr.errorLogs) && dr.errorLogs.length > 0 && (
                      <div>
                        <span className="block text-[10px] font-medium text-red-400/80 uppercase mb-2">
                          Error Log ({dr.errorLogs.length} entries)
                        </span>
                        <div className="rounded-lg bg-[var(--surface-secondary)] border border-themed overflow-hidden max-h-64 overflow-y-auto">
                          {(dr.errorLogs as { timestamp: string; type: string; message: string; stack?: string; url?: string; status?: number }[]).map((log, i) => {
                            const typeColors: Record<string, string> = {
                              fetch: "text-amber-400 bg-amber-500/10",
                              console: "text-red-400 bg-red-500/10",
                              error: "text-red-400 bg-red-500/10",
                              rejection: "text-blue-400 bg-blue-500/10",
                            };
                            return (
                              <div key={i} className="px-3 py-2 border-b border-themed last:border-0 text-xs">
                                <div className="flex items-center gap-2 mb-1">
                                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${typeColors[log.type] ?? "text-themed-muted bg-black/5 dark:bg-white/5"}`}>
                                    {log.type}
                                  </span>
                                  {log.status && <span className="text-amber-400 font-mono">{log.status}</span>}
                                  {log.url && <span className="text-themed-dim font-mono truncate">{log.url}</span>}
                                  <span className="text-themed-dim ml-auto shrink-0">{new Date(log.timestamp).toLocaleTimeString()}</span>
                                </div>
                                <p className="text-themed-muted font-mono break-all">{log.message}</p>
                                {log.stack && (
                                  <pre className="mt-1 text-[10px] text-themed-dim font-mono whitespace-pre-wrap break-all max-h-24 overflow-y-auto">
                                    {log.stack}
                                  </pre>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block text-[10px] font-medium text-themed-dim uppercase mb-1">Admin Note</label>
                      <textarea
                        defaultValue={dr.adminNote ?? ""}
                        rows={2}
                        placeholder="Add internal notes about this issue..."
                        className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed resize-none"
                        onBlur={(e) => {
                          const val = e.target.value.trim();
                          if (val !== (dr.adminNote ?? "")) {
                            onUpdateDebugRequest(dr.id, { adminNote: val });
                          }
                        }}
                      />
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <span className="text-xs text-themed-dim mr-1">Set status:</span>
                      {(["OPEN", "IN_PROGRESS", "RESOLVED", "DISMISSED"] as const).map((s) => (
                        <button
                          key={s}
                          disabled={dr.status === s || isUpdating}
                          onClick={() => onUpdateDebugRequest(dr.id, { status: s })}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all disabled:opacity-30 ${
                            dr.status === s
                              ? statusColors[s]
                              : "text-themed-muted hover:bg-black/5 dark:hover:bg-white/5 border border-themed"
                          }`}
                        >
                          {isUpdating ? "..." : s === "IN_PROGRESS" ? "In Progress" : s.charAt(0) + s.slice(1).toLowerCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {/* Pagination */}
          {debugData.total > debugData.limit && (
            <div className="flex items-center justify-center gap-3 pt-4">
              <button
                disabled={debugData.page <= 1}
                onClick={() => { const p = debugData.page - 1; setDebugPage(p); onLoadDebugRequests(undefined, p); }}
                className="px-3 py-1.5 rounded-lg text-sm text-themed-muted hover:text-themed hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-30"
              >
                Previous
              </button>
              <span className="text-xs text-themed-dim">
                Page <span className="font-mono tabular-nums">{debugData.page}</span> of <span className="font-mono tabular-nums">{Math.ceil(debugData.total / debugData.limit)}</span>
              </span>
              <button
                disabled={debugData.page >= Math.ceil(debugData.total / debugData.limit)}
                onClick={() => { const p = debugData.page + 1; setDebugPage(p); onLoadDebugRequests(undefined, p); }}
                className="px-3 py-1.5 rounded-lg text-sm text-themed-muted hover:text-themed hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-30"
              >
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </motion.div>
  );
}
