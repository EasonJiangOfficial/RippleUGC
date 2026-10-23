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
import { StatCard } from "@/components/ui/StatCard";
import { DebugContextPill, type DebugRequestsData } from "./AdminUI";
import { AdminPlanBadge } from "./AdminPlanControl";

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
          <StatCard label="Total" value={debugData.summary.total} icon={Bug} />
          <StatCard label="Open" value={debugData.summary.open} icon={AlertTriangle} tone="danger" />
          <StatCard label="In Progress" value={debugData.summary.inProgress} icon={Clock} tone="warn" />
          <StatCard label="Resolved" value={debugData.summary.resolved} icon={CheckCircle2} tone="ok" />
          <StatCard label="Dismissed" value={debugData.summary.dismissed} icon={EyeOff} />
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
                ? "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                : "text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)]"
            }`}
          >
            {f === "" ? "All" : f === "IN_PROGRESS" ? "In Progress" : f.charAt(0) + f.slice(1).toLowerCase()}
          </button>
        ))}
        <button
          onClick={() => onLoadDebugRequests()}
          className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--color-primary)] text-xs font-medium transition-colors"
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
              OPEN: "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)]",
              IN_PROGRESS: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]",
              RESOLVED: "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]",
              DISMISSED: "bg-[var(--surface-hover)] text-themed-muted border-themed",
            };

            return (
              <div key={dr.id} className="rounded-xl border border-themed bg-[var(--surface)] !p-0 overflow-hidden">
                {/* Header row */}
                <button
                  onClick={() => setExpandedDebugId(isExpanded ? null : dr.id)}
                  className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <ChevronDown className={`w-4 h-4 text-themed-dim shrink-0 transition-transform ${isExpanded ? "rotate-180" : ""}`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-themed truncate">{dr.errorMessage}</p>
                    <div className="flex items-center gap-3 mt-1 text-xs text-themed-dim">
                      <span>{dr.userEmail}</span>
                      <span>{new Date(dr.occurredAt).toLocaleString()}</span>
                      {/* ⛳ The shared badge. This was a THIRD hand-rolled plan
                          pill and it coloured only PRO, so LITE, MAX and ADMIN
                          every one of them rendered as the same grey "unknown"
                          chip — an operator triaging a MAX customer's crash
                          could not tell them from a lapsed free account, on the
                          screen where tier IS the triage signal. */}
                      <AdminPlanBadge plan={dr.userPlan} className="uppercase" />
                    </div>
                  </div>
                  <span className={`shrink-0 px-2 py-1 rounded-lg border text-xs font-medium ${statusColors[dr.status] ?? ""}`}>
                    {dr.status === "IN_PROGRESS" ? "In Progress" : dr.status.charAt(0) + dr.status.slice(1).toLowerCase()}
                  </span>
                </button>

                {/* Expanded details */}
                {isExpanded && (
                  <div className="border-t border-themed px-4 py-4 space-y-4">
                    <div className="rounded-lg bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] p-3">
                      <span className="block text-micro font-medium text-[var(--color-danger)] uppercase mb-1">Error Message</span>
                      <p className="text-sm text-themed break-all">{dr.errorMessage}</p>
                    </div>

                    {dr.userNote && (
                      <div className="rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] p-3">
                        <span className="block text-micro font-medium text-[var(--color-primary)] uppercase mb-1">User Description</span>
                        <p className="text-sm text-themed">{dr.userNote}</p>
                      </div>
                    )}

                    <div>
                      <span className="block text-micro font-medium text-themed-dim uppercase mb-2">User Context</span>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                        <DebugContextPill label="User" value={dr.userName ?? dr.userEmail} />
                        <DebugContextPill label="Plan" value={dr.userPlan} />
                        <DebugContextPill label="Account Age" value={`${dr.accountAge}d`} />
                        <DebugContextPill label="Posts" value={String(dr.totalPosts)} />
                        <DebugContextPill label="Videos" value={String(dr.totalVideos)} />
                        <DebugContextPill label="Accounts" value={String(dr.connectedAccounts)} />
                        <DebugContextPill label="UGC Deals" value={String(dr.totalCampaigns)} />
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
                        <span className="block text-micro font-medium text-[var(--color-danger)] uppercase mb-2">
                          Error Log ({dr.errorLogs.length} entries)
                        </span>
                        <div className="rounded-lg bg-[var(--surface-secondary)] border border-themed overflow-hidden max-h-64 overflow-y-auto">
                          {(dr.errorLogs as { timestamp: string; type: string; message: string; stack?: string; url?: string; status?: number }[]).map((log, i) => {
                            const typeColors: Record<string, string> = {
                              fetch: "text-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)]",
                              console: "text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]",
                              error: "text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]",
                              rejection: "text-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]",
                            };
                            return (
                              <div key={i} className="px-3 py-2 border-b border-themed last:border-0 text-xs">
                                <div className="flex items-center gap-2 mb-1">
                                  <span className={`px-1.5 py-0.5 rounded text-micro font-bold uppercase ${typeColors[log.type] ?? "text-themed-muted bg-[var(--surface-hover)]"}`}>
                                    {log.type}
                                  </span>
                                  {log.status && <span className="text-[var(--color-warning)] font-mono">{log.status}</span>}
                                  {log.url && <span className="text-themed-dim font-mono truncate">{log.url}</span>}
                                  <span className="text-themed-dim ml-auto shrink-0">{new Date(log.timestamp).toLocaleTimeString()}</span>
                                </div>
                                <p className="text-themed-muted font-mono break-all">{log.message}</p>
                                {log.stack && (
                                  <pre className="mt-1 text-micro text-themed-dim font-mono whitespace-pre-wrap break-all max-h-24 overflow-y-auto">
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
                      <label className="block text-micro font-medium text-themed-dim uppercase mb-1">Admin Note</label>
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
                              : "text-themed-muted hover:bg-[var(--surface-hover)] border border-themed"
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
                className="px-3 py-1.5 rounded-lg text-sm text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)] disabled:opacity-30"
              >
                Previous
              </button>
              <span className="text-xs text-themed-dim">
                Page <span className="font-mono tabular-nums">{debugData.page}</span> of <span className="font-mono tabular-nums">{Math.ceil(debugData.total / debugData.limit)}</span>
              </span>
              <button
                disabled={debugData.page >= Math.ceil(debugData.total / debugData.limit)}
                onClick={() => { const p = debugData.page + 1; setDebugPage(p); onLoadDebugRequests(undefined, p); }}
                className="px-3 py-1.5 rounded-lg text-sm text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)] disabled:opacity-30"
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
