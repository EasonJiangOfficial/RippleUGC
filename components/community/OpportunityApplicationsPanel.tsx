"use client";

/**
 * Leader-side expandable applications drawer for one opportunity. Lazy-loads
 * GET /api/community/opportunities/[id]/applications on first expand, then
 * renders each applicant with Accept/Decline. Accepting past the slot cap
 * returns 409 { error: "slots_full" } → surfaced as a warning toast. A decision
 * may flip the parent opportunity's status (fills → CLOSED), so `onDecision`
 * lets the board refetch its counts.
 */
import { useCallback, useState } from "react";
import { ChevronDown, ChevronRight, Check, X } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import { Spinner } from "@/components/ui/Spinner";
import {
  type ApplicationStatus,
  type LeaderApplication,
  type LeaderApplicationsResponse,
} from "./opportunities-shared";

const STATUS_PILL: Record<ApplicationStatus, string> = {
  PENDING: "bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] text-[var(--color-warning)]",
  ACCEPTED: "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]",
  DECLINED: "bg-themed-hover text-themed-dim",
};

export function OpportunityApplicationsPanel({
  opportunityId,
  count,
  onDecision,
}: {
  opportunityId: string;
  count: number;
  onDecision: () => void;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [apps, setApps] = useState<LeaderApplication[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<string | null>(null);

  const load = useCallback(
    async (cursor?: string) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        if (cursor) params.set("cursor", cursor);
        const qs = params.toString();
        const res = await fetch(
          `/api/community/opportunities/${opportunityId}/applications${qs ? `?${qs}` : ""}`,
        );
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as LeaderApplicationsResponse;
        setApps((prev) => (cursor ? [...prev, ...data.applications] : data.applications));
        setNextCursor(data.nextCursor);
        setLoaded(true);
      } catch {
        toast.error("Failed to load applications.");
      } finally {
        setLoading(false);
      }
    },
    [opportunityId, toast],
  );

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !loaded) void load();
  }

  async function decide(app: LeaderApplication, status: "ACCEPTED" | "DECLINED") {
    setDeciding(app.id);
    try {
      const res = await fetch(
        `/api/community/opportunities/${opportunityId}/applications/${app.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status }),
        },
      );
      if (res.status === 409) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (data.error === "slots_full") {
          toast.warning("All slots are full — close it or raise the slot count first.");
        } else {
          toast.error("Couldn't update this application.");
        }
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      // Reflect the new status locally (new array — never mutate state).
      setApps((prev) =>
        prev.map((a) => (a.id === app.id ? { ...a, status } : a)),
      );
      toast.success(status === "ACCEPTED" ? "Applicant accepted." : "Applicant declined.");
      onDecision();
    } catch {
      toast.error("Couldn't update this application.");
    } finally {
      setDeciding(null);
    }
  }

  return (
    <div className="mt-3 border-t border-themed pt-3">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-themed-muted transition hover:text-themed"
      >
        {open ? (
          <ChevronDown className="h-4 w-4" />
        ) : (
          <ChevronRight className="h-4 w-4" />
        )}
        Applications ({count})
      </button>

      {open && (
        <div className="mt-3 space-y-2">
          {loading && apps.length === 0 ? (
            <div className="flex justify-center py-4">
              <Spinner size="sm" />
            </div>
          ) : apps.length === 0 ? (
            <p className="py-2 text-sm text-themed-dim">No applications yet.</p>
          ) : (
            apps.map((a) => (
              <div
                key={a.id}
                className="flex items-start justify-between gap-3 rounded-lg bg-themed-hover px-3 py-2.5"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  {a.applicant?.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={a.applicant.image}
                      alt=""
                      className="mt-0.5 h-7 w-7 shrink-0 rounded-full object-cover"
                    />
                  ) : (
                    <div className="mt-0.5 h-7 w-7 shrink-0 rounded-full bg-themed-hover" />
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-themed">
                      {a.applicant?.name ?? "Former member"}
                    </p>
                    {a.note && (
                      <p className="mt-0.5 text-xs text-themed-muted">{a.note}</p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {a.status === "PENDING" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void decide(a, "DECLINED")}
                        disabled={deciding === a.id}
                        aria-label="Decline applicant"
                        className="rounded-lg p-1.5 text-themed-dim transition hover:bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] hover:text-[var(--color-danger)] disabled:opacity-50"
                      >
                        <X className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void decide(a, "ACCEPTED")}
                        disabled={deciding === a.id}
                        aria-label="Accept applicant"
                        className="rounded-lg p-1.5 text-themed-dim transition hover:bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] hover:text-[var(--color-success)] disabled:opacity-50"
                      >
                        <Check className="h-4 w-4" />
                      </button>
                    </>
                  ) : (
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_PILL[a.status]}`}
                    >
                      {a.status.toLowerCase()}
                    </span>
                  )}
                </div>
              </div>
            ))
          )}

          {nextCursor && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => void load(nextCursor)}
                disabled={loading}
                className="text-sm font-medium text-themed-muted transition hover:text-themed disabled:opacity-50"
              >
                {loading ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
