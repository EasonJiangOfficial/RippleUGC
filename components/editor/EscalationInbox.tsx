"use client";

/**
 * THE ESCALATION INBOX — one triage list, two lanes.
 *
 *   variant="org"   → /api/org/escalations          (the org's own rows)
 *   variant="admin" → /api/admin/edit-escalations   (every row, plus the
 *                     `brandId IS NULL` rows that have no org inbox at all)
 *
 * `status` is a stored column, so a row leaves this list only because a HUMAN
 * pressed one of these buttons. Nothing auto-resolves. See the docblock on
 * lib/editor/escalation.ts for why that is not the obvious design.
 *
 * READ + TRIAGE ONLY. This surface never touches a post: it cannot change a
 * phase, a status, or which video would publish.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Building2, Clock, Inbox } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  ESCALATION_STATUSES,
  type EscalationListItem,
  type EscalationStatus,
} from "@/lib/editor/escalation";

type Counts = Record<EscalationStatus, number>;

export type EscalationInboxProps =
  | { readonly variant: "org"; readonly orgKind: "brand" | "community" }
  | { readonly variant: "admin"; readonly orgKind?: never };

const REASON_LABEL: Record<string, string> = {
  CLAIM_TIMEOUT: "Nobody picked this up",
  DELIVERY_TIMEOUT: "The edit is late",
  EDITOR_BLOCKED: "The editor is stuck",
  CREATOR_REPORTED: "The creator reported a problem",
};

const STATUS_LABEL: Record<EscalationStatus, string> = {
  OPEN: "Open",
  IN_PROGRESS: "Working on it",
  RESOLVED: "Resolved",
  DISMISSED: "Dismissed",
};

const STATUS_BADGE: Record<EscalationStatus, "error" | "warning" | "success" | "default"> = {
  OPEN: "error",
  IN_PROGRESS: "warning",
  RESOLVED: "success",
  DISMISSED: "default",
};

/** "3 days ago", with no dependency and no clock in the render path. */
function ageLabel(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return "just now";
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function whoLabel(item: EscalationListItem): string {
  const user = item.post?.user;
  if (!user) return "Unknown creator";
  return user.name?.trim() || user.email;
}

export function EscalationInbox(props: EscalationInboxProps) {
  const isAdmin = props.variant === "admin";
  const orgKind = props.variant === "org" ? props.orgKind : null;

  const [status, setStatus] = useState<EscalationStatus | null>("OPEN");
  const [items, setItems] = useState<EscalationListItem[] | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const listUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (orgKind) params.set("orgKind", orgKind);
    if (status) params.set("status", status);
    const qs = params.toString();
    const base = isAdmin ? "/api/admin/edit-escalations" : "/api/org/escalations";
    return qs ? `${base}?${qs}` : base;
  }, [isAdmin, orgKind, status]);

  const load = useCallback(async () => {
    try {
      const res = await fetch(listUrl);
      if (!res.ok) {
        setFailed(true);
        setItems([]);
        return;
      }
      const data = (await res.json()) as {
        escalations?: EscalationListItem[];
        counts?: Counts;
      };
      setFailed(false);
      setItems(Array.isArray(data.escalations) ? data.escalations : []);
      setCounts(data.counts ?? null);
    } catch {
      setFailed(true);
      setItems([]);
    }
  }, [listUrl]);

  useEffect(() => {
    void load();
  }, [load]);

  const setRowStatus = useCallback(
    async (id: string, next: EscalationStatus) => {
      setBusyId(id);
      try {
        const url = isAdmin
          ? `/api/admin/edit-escalations/${id}`
          : `/api/org/escalations/${id}?orgKind=${orgKind}`;
        const res = await fetch(url, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: next }),
        });
        if (res.ok) await load();
        else setFailed(true);
      } catch {
        setFailed(true);
      } finally {
        setBusyId(null);
      }
    },
    [isAdmin, load, orgKind],
  );

  return (
    <GlassCard data-testid="escalation-inbox">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-themed pb-4">
        <div className="flex items-center gap-2.5">
          <AlertTriangle className="mt-0.5 shrink-0 h-4 w-4 text-themed-dim" />
          <div>
            <h2 className="text-body-sm text-themed">Escalations</h2>
            <p className="text-caption text-themed-muted">
              {isAdmin
                ? "Editing jobs that need Ripple to step in."
                : "Editing jobs that need a person to step in."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter escalations">
          {[null, ...ESCALATION_STATUSES].map((value) => {
            const active = status === value;
            const label = value ? STATUS_LABEL[value] : "All";
            const count = value && counts ? counts[value] : null;
            return (
              <button
                key={label}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatus(value)}
                data-testid={`escalation-filter-${value ?? "ALL"}`}
                className={`rounded-full border px-3 py-1 text-control transition-colors ${
                  active
                    ? "border-[var(--color-primary)] text-[var(--color-primary)]"
                    : "border-themed text-themed-muted hover:text-themed"
                }`}
                style={
                  active
                    ? {
                        backgroundColor:
                          "color-mix(in srgb, var(--color-primary) 12%, transparent)",
                      }
                    : undefined
                }
              >
                {label}
                {count !== null && count > 0 ? ` (${count})` : ""}
              </button>
            );
          })}
        </div>
      </div>

      {items === null ? (
        <div className="flex justify-center py-8">
          <RippleLoader variant="inline" hideLabel label="Loading escalations" />
        </div>
      ) : failed && items.length === 0 ? (
        <p className="py-8 text-center text-body-sm text-themed-muted">
          Ripple could not load the escalations. Refresh to try again.
        </p>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <Inbox className="h-6 w-6 text-themed-muted" />
          <p className="text-body-sm text-themed-muted">
            Nothing to look at. Every editing job is on track.
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const rowStatus = (
              ESCALATION_STATUSES as readonly string[]
            ).includes(item.status)
              ? (item.status as EscalationStatus)
              : "OPEN";
            const closed = rowStatus === "RESOLVED" || rowStatus === "DISMISSED";
            const busy = busyId === item.id;
            return (
              <li
                key={item.id}
                data-testid="escalation-row"
                className="rounded-xl border border-themed surface-secondary px-3 py-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-body-sm font-medium text-themed">
                      {REASON_LABEL[item.reason] ?? item.reason}
                    </p>
                    <p className="mt-0.5 text-caption text-themed-muted">
                      {whoLabel(item)}
                      {item.revisionNumber !== null
                        ? ` · round ${item.revisionNumber}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {isAdmin && item.brandId === null ? (
                      <Badge variant="glass" data-testid="escalation-platform-badge">
                        <Building2 className="mr-1 inline h-3 w-3" />
                        Ripple queue
                      </Badge>
                    ) : null}
                    <Badge variant={STATUS_BADGE[rowStatus]}>
                      {STATUS_LABEL[rowStatus]}
                    </Badge>
                    <span className="flex items-center gap-1 font-mono text-micro tabular-nums text-themed-muted">
                      <Clock className="h-3 w-3" />
                      {ageLabel(item.createdAt)}
                    </span>
                  </div>
                </div>

                {item.note ? (
                  <p className="mt-2 whitespace-pre-wrap text-body-sm text-themed-muted">
                    {item.note}
                  </p>
                ) : null}
                {closed && item.resolutionNote ? (
                  <p className="mt-2 whitespace-pre-wrap text-body-sm text-themed-muted">
                    Outcome: {item.resolutionNote}
                  </p>
                ) : null}

                <div className="mt-3 flex flex-wrap gap-2">
                  {closed ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      isLoading={busy}
                      onClick={() => void setRowStatus(item.id, "OPEN")}
                    >
                      Reopen
                    </Button>
                  ) : (
                    <>
                      {rowStatus === "OPEN" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          isLoading={busy}
                          onClick={() =>
                            void setRowStatus(item.id, "IN_PROGRESS")
                          }
                        >
                          I am on it
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        isLoading={busy}
                        onClick={() => void setRowStatus(item.id, "RESOLVED")}
                      >
                        Resolve
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        isLoading={busy}
                        onClick={() => void setRowStatus(item.id, "DISMISSED")}
                      >
                        Dismiss
                      </Button>
                    </>
                  )}
                  <a
                    href={`/posts/${item.scheduledPostId}`}
                    className="self-center text-control font-medium text-[var(--color-primary)] hover:underline"
                  >
                    Open the post
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </GlassCard>
  );
}
