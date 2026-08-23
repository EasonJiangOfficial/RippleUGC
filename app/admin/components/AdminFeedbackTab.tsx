"use client";

import { useState, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import {
  MessageSquare,
  Bug,
  Lightbulb,
  AlertTriangle,
  HelpCircle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
} from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

interface FeedbackItem {
  id: string;
  userId: string;
  userEmail: string;
  userName: string | null;
  category: "BUG" | "FEATURE_REQUEST" | "USABILITY" | "OTHER";
  message: string;
  pageUrl: string | null;
  screenshotUrl: string | null;
  status: "OPEN" | "ACKNOWLEDGED" | "RESOLVED" | "DISMISSED";
  adminNote: string | null;
  createdAt: string;
}

interface FeedbackSummary {
  open: number;
  acknowledged: number;
  resolved: number;
  dismissed: number;
  total: number;
}

// Badge/icon color pairs. The badge text renders at 10px, so each `color`
// MUST clear 4.5:1 against the tinted surface in BOTH themes — hence every
// value is a light/dark-aware pair (light text-*-700 on light surfaces,
// dark:text-*-300 on dark). Category/status differentiation is carried by the
// `bg` tint lightness (blue-300/10 … blue-600/10), not by an illegibly-light
// text hue. Semantic tones (red = bug/danger, emerald = resolved/success,
// zinc = dismissed/neutral) are kept; everything non-semantic stays blue.
const CATEGORY_CONFIG = {
  BUG: { label: "Bug", icon: Bug, color: "text-[var(--color-danger)]", bg: "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]" },
  FEATURE_REQUEST: { label: "Feature", icon: Lightbulb, color: "text-[var(--color-primary)]", bg: "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]" },
  USABILITY: { label: "Usability", icon: AlertTriangle, color: "text-[var(--color-primary)]", bg: "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]" },
  OTHER: { label: "Other", icon: HelpCircle, color: "text-[var(--color-primary)]", bg: "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]" },
};

const STATUS_CONFIG = {
  OPEN: { label: "Open", color: "text-[var(--color-primary)]", bg: "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]" },
  ACKNOWLEDGED: { label: "Acknowledged", color: "text-[var(--color-primary)]", bg: "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]" },
  RESOLVED: { label: "Resolved", color: "text-[var(--color-success)]", bg: "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)]" },
  DISMISSED: { label: "Dismissed", color: "text-themed-muted", bg: "bg-[var(--surface-hover)]" },
};

export default function AdminFeedbackTab() {
  const [feedbacks, setFeedbacks] = useState<FeedbackItem[]>([]);
  const [summary, setSummary] = useState<FeedbackSummary | null>(null);
  const [filter, setFilter] = useState<string>("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [noteEdits, setNoteEdits] = useState<Record<string, string>>({});

  const loadFeedback = useCallback(async (statusFilter?: string, pageNum?: number) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      const f = statusFilter ?? filter;
      const p = pageNum ?? page;
      if (f) params.set("status", f);
      params.set("page", String(p));
      params.set("limit", "20");
      const res = await fetch(`/api/admin/feedback?${params}`);
      if (res.ok) {
        const data = await res.json();
        setFeedbacks(data.feedbacks);
        setTotal(data.total);
        setSummary(data.summary);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [filter, page]);

  useEffect(() => {
    loadFeedback();
  }, [loadFeedback]);

  const handleUpdateStatus = async (id: string, status: string) => {
    setUpdatingId(id);
    try {
      const res = await fetch("/api/admin/feedback", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status }),
      });
      if (res.ok) {
        loadFeedback();
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const handleSaveNote = async (id: string) => {
    const note = noteEdits[id];
    if (note === undefined) return;
    setUpdatingId(id);
    try {
      const res = await fetch("/api/admin/feedback", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, adminNote: note }),
      });
      if (res.ok) {
        loadFeedback();
        setNoteEdits((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const totalPages = Math.ceil(total / 20);

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -12 }}
      className="space-y-6"
    >
      {/* Summary strip */}
      {summary && (
        <div className="surface-card p-0 overflow-hidden">
          <div className="grid grid-cols-5 divide-x divide-[var(--glass-border)]">
            {/* Only "Open" earns a tone, and only when there IS something
                open: five differently-coloured zeroes read as five states in
                play on an empty queue. Everything else is neutral ink (§6). */}
            {[
              { label: "Total", value: summary.total, tone: null },
              { label: "Open", value: summary.open, tone: "text-[var(--color-warning)]" },
              { label: "Acknowledged", value: summary.acknowledged, tone: null },
              { label: "Resolved", value: summary.resolved, tone: null },
              { label: "Dismissed", value: summary.dismissed, tone: null },
            ].map((stat) => (
              <div key={stat.label} className="flex items-center gap-3 p-4">
                <div>
                  <p className="text-label text-themed-dim">{stat.label}</p>
                  <p
                    className={`nums text-body-sm ${
                      stat.tone && stat.value > 0 ? stat.tone : "text-themed"
                    }`}
                  >
                    {stat.value}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex gap-2">
        {["", "OPEN", "ACKNOWLEDGED", "RESOLVED", "DISMISSED"].map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => { setFilter(f); setPage(1); loadFeedback(f, 1); }}
            /* A filter chip is a selection, not the view's action: the
               selected one is the raised neutral rung (§6). */
            className={`text-control min-h-[28px] rounded-md px-2.5 transition-colors duration-state ease-state ${
              filter === f
                ? "border border-themed bg-[var(--surface-secondary)] text-themed"
                : "border border-transparent text-themed-muted hover:text-themed"
            }`}
          >
            {f || "All"}
          </button>
        ))}
      </div>

      {/* Feedback list */}
      {loading ? (
        <div className="flex items-center justify-center p-12">
          <RippleLoader variant="inline" />
        </div>
      ) : feedbacks.length === 0 ? (
        <div className="surface-card p-12 text-center">
          <MessageSquare className="h-8 w-8 text-themed-dim mx-auto mb-3" />
          <p className="text-sm text-themed-muted">No feedback found</p>
        </div>
      ) : (
        <div className="space-y-3">
          {feedbacks.map((fb) => {
            const catConfig = CATEGORY_CONFIG[fb.category];
            const statusConfig = STATUS_CONFIG[fb.status];
            const CatIcon = catConfig.icon;
            const expanded = expandedId === fb.id;

            return (
              <div key={fb.id} className="surface-card overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : fb.id)}
                  className="w-full flex items-center gap-3 p-4 text-left hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-secondary)]">
                    <CatIcon className={`h-4 w-4 ${catConfig.color}`} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-themed truncate">
                        {fb.userName ?? fb.userEmail}
                      </span>
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${statusConfig.bg} ${statusConfig.color}`}>
                        {statusConfig.label}
                      </span>
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${catConfig.bg} ${catConfig.color}`}>
                        {catConfig.label}
                      </span>
                    </div>
                    <p className="text-xs text-themed-muted truncate mt-0.5">
                      {fb.message.slice(0, 100)}{fb.message.length > 100 ? "..." : ""}
                    </p>
                  </div>
                  <span className="text-[10px] text-themed-dim shrink-0">
                    {new Date(fb.createdAt).toLocaleDateString()}
                  </span>
                  {expanded ? (
                    <ChevronUp className="h-4 w-4 text-themed-dim shrink-0" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-themed-dim shrink-0" />
                  )}
                </button>

                {expanded && (
                  <div className="border-t border-[var(--glass-border)] p-4 space-y-4">
                    <div className="text-sm text-themed whitespace-pre-wrap">{fb.message}</div>

                    {fb.screenshotUrl && (
                      <div>
                        <p className="text-xs font-medium text-themed-muted mb-1.5">Screenshot</p>
                        <a
                          href={fb.screenshotUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="group relative inline-block"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={fb.screenshotUrl}
                            alt="Feedback screenshot"
                            className="max-h-64 max-w-full rounded-lg border border-[var(--glass-border)] object-contain"
                          />
                          <span className="absolute top-2 right-2 flex items-center gap-1 rounded-md bg-black/60 px-2 py-1 text-[10px] text-white opacity-0 group-hover:opacity-100 transition-opacity">
                            <ExternalLink className="h-3 w-3" />
                            Open
                          </span>
                        </a>
                      </div>
                    )}

                    {fb.pageUrl && (
                      <p className="text-xs text-themed-dim">
                        Page: <span className="text-themed-muted">{fb.pageUrl}</span>
                      </p>
                    )}
                    <p className="text-xs text-themed-dim">
                      User: <span className="text-themed-muted">{fb.userEmail}</span>
                    </p>

                    {/* Status buttons */}
                    <div className="flex gap-2">
                      {(["OPEN", "ACKNOWLEDGED", "RESOLVED", "DISMISSED"] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => handleUpdateStatus(fb.id, s)}
                          disabled={fb.status === s || updatingId === fb.id}
                          className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                            fb.status === s
                              ? `${STATUS_CONFIG[s].bg} ${STATUS_CONFIG[s].color}`
                              : "text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)]"
                          } disabled:opacity-40`}
                        >
                          {STATUS_CONFIG[s].label}
                        </button>
                      ))}
                    </div>

                    {/* Admin note */}
                    <div>
                      <label className="text-xs font-medium text-themed-muted block mb-1">
                        Admin Note
                      </label>
                      <textarea
                        value={noteEdits[fb.id] ?? fb.adminNote ?? ""}
                        onChange={(e) =>
                          setNoteEdits((prev) => ({ ...prev, [fb.id]: e.target.value }))
                        }
                        rows={2}
                        className="w-full rounded-lg border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed resize-none focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
                        placeholder="Add a note..."
                      />
                      {noteEdits[fb.id] !== undefined && noteEdits[fb.id] !== (fb.adminNote ?? "") && (
                        <button
                          type="button"
                          onClick={() => handleSaveNote(fb.id)}
                          disabled={updatingId === fb.id}
                          className="mt-1 rounded-lg bg-[var(--color-primary)] px-3 py-1 text-xs font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] disabled:opacity-40"
                        >
                          {updatingId === fb.id ? "Saving..." : "Save Note"}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => { setPage((p) => Math.max(1, p - 1)); }}
            disabled={page <= 1}
            className="rounded-lg px-3 py-1.5 text-xs text-themed-muted hover:text-themed disabled:opacity-40"
          >
            Previous
          </button>
          <span className="text-xs text-themed-muted">
            Page {page} of {totalPages}
          </span>
          <button
            type="button"
            onClick={() => { setPage((p) => Math.min(totalPages, p + 1)); }}
            disabled={page >= totalPages}
            className="rounded-lg px-3 py-1.5 text-xs text-themed-muted hover:text-themed disabled:opacity-40"
          >
            Next
          </button>
        </div>
      )}
    </motion.div>
  );
}
