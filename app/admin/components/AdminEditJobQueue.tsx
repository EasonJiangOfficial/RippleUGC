"use client";

/**
 * AdminEditJobQueue — every marketplace EditRequest, newest first.
 *
 * Mounted from the Editors tab (Jobs segment). Read-only: decisions live on
 * the Escalations segment. An open escalation count on a row is a pointer,
 * not a second inbox.
 */
import { useCallback, useEffect, useState } from "react";
import { Film } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { AdminSegmented } from "./AdminPrimitives";
import type { AdminEditJobDto } from "@/lib/editor/admin-queue";

type StatusFilter = "ALL" | "AVAILABLE" | "CLAIMED" | "DELIVERED" | "CANCELLED";

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "AVAILABLE", label: "Open" },
  { value: "CLAIMED", label: "Claimed" },
  { value: "DELIVERED", label: "Delivered" },
  { value: "CANCELLED", label: "Cancelled" },
];

function personLabel(person: { name: string | null; email: string } | null): string {
  if (!person) return "—";
  return person.name || person.email;
}

function statusLabel(status: string): string {
  switch (status) {
    case "AVAILABLE":
      return "Open";
    case "CLAIMED":
      return "Claimed";
    case "DELIVERED":
      return "Delivered";
    case "CANCELLED":
      return "Cancelled";
    default:
      return status;
  }
}

function formatWhen(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}

export default function AdminEditJobQueue() {
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [jobs, setJobs] = useState<AdminEditJobDto[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const qs = status === "ALL" ? "" : `?status=${status}`;
      const res = await fetch(`/api/admin/edit-requests${qs}`);
      if (!res.ok) {
        setError("Could not load the job queue.");
        return;
      }
      const data = (await res.json()) as { jobs?: AdminEditJobDto[]; total?: number };
      setJobs(data.jobs ?? []);
      setTotal(typeof data.total === "number" ? data.total : (data.jobs ?? []).length);
    } catch {
      setError("Could not load the job queue.");
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-themed">
            <Film className="h-5 w-5 text-[var(--color-primary)]" aria-hidden />
            Edit jobs
            {jobs !== null && (
              <span
                data-testid="admin-edit-jobs-count"
                className="rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-xs font-semibold text-themed-muted"
              >
                {total}
              </span>
            )}
          </h2>
          <p className="mt-1 text-sm text-themed-muted">
            Every paid edit request on the marketplace. Disputes are decided on
            the Escalations segment.
          </p>
        </div>
        <AdminSegmented
          options={STATUS_OPTIONS}
          value={status}
          onChange={setStatus}
          ariaLabel="Filter edit jobs by status"
          size="sm"
        />
      </div>

      {error && (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}

      {jobs === null ? (
        <div className="flex justify-center py-10">
          <RippleLoader variant="inline" label="Loading edit jobs" size={20} />
        </div>
      ) : jobs.length === 0 ? (
        <p
          data-testid="admin-edit-jobs-empty"
          className="py-6 text-center text-sm text-themed-muted"
        >
          No edit jobs in this filter.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead>
              <tr className="border-b border-themed text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                <th className="py-2 pr-4">Job</th>
                <th className="w-px py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Creator</th>
                <th className="py-2 pr-4">Editor</th>
                <th className="w-px py-2 pr-4">Revisions</th>
                <th className="w-px py-2 pr-4">Flags</th>
                <th className="w-px py-2 pr-4">Created</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id} className="border-b border-themed last:border-0">
                  <td className="py-2.5 pr-4">
                    <div className="font-medium text-themed">
                      {job.title || job.caption || "Untitled edit"}
                    </div>
                    <div className="text-xs text-themed-dim">
                      {job.creditsCharged} credits
                      {job.trialSubsidised ? " · trial subsidy" : ""}
                    </div>
                  </td>
                  <td className="w-px py-2.5 pr-4">
                    <span className="whitespace-nowrap rounded-full border border-themed px-2.5 py-1 text-xs font-medium text-themed-muted">
                      {statusLabel(job.status)}
                    </span>
                  </td>
                  <td className="py-2.5 pr-4 text-themed-muted">
                    {personLabel(job.creator)}
                  </td>
                  <td className="py-2.5 pr-4 text-themed-muted">
                    {personLabel(job.editor)}
                  </td>
                  <td className="w-px py-2.5 pr-4 text-themed-muted">
                    {job.revisionCount}
                  </td>
                  <td className="w-px py-2.5 pr-4 text-themed-muted">
                    {job.escalationCount}
                  </td>
                  <td className="w-px py-2.5 pr-4 text-themed-dim">
                    {formatWhen(job.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
