"use client";

/**
 * AdminEditJobQueue — every post an in-house editor has, or has had, in hand.
 *
 * Combines named-editor posts and public-pool EditRequest jobs.
 *
 * READ ONLY. Every decision that moves a job (hand off, start, finish, request
 * a revision, accept the cut) already has a surface that owns it. This is a
 * window on the lane, not a second inbox.
 */
import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Film, PauseCircle } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { AdminSectionHeader } from "./AdminSectionHeader";
import { AdminSegmented } from "./AdminPrimitives";
import { Badge } from "@/components/ui/Badge";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

/**
 * The row shape GET /api/admin/edit-jobs returns. Declared here — the view
 * owns its view model — and imported type-only by the route, because a Next
 * route.ts may export nothing but its handlers.
 */
export interface AdminEditJobDto {
  id: string;
  title: string;
  scheduledAt: string | null;
  createdAt: string;
  creativePhase: string;
  editorState: string;
  creator: { name: string | null; email: string } | null;
  editor: { name: string | null; email: string } | null;
  revisionCount: number;
  editNetMs: number;
  breakCount: number;
  editStartedAt: string | null;
  editDoneAt: string | null;
  deliveredAt: string | null;
  /** From lib/posts/editor-hold.ts — the single authority on "still held". */
  heldReason: string | null;
}

type StatusFilter = "ALL" | "UNCLAIMED" | "IN_PROGRESS" | "DELIVERED";

const STATUS_OPTIONS: readonly { value: StatusFilter; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "UNCLAIMED", label: "Waiting" },
  { value: "IN_PROGRESS", label: "Editing" },
  { value: "DELIVERED", label: "Delivered" },
];

function personLabel(person: { name: string | null; email: string } | null): string {
  if (!person) return "—";
  return person.name || person.email;
}

/** What the editor is doing with this row right now. */
function stateLabel(job: AdminEditJobDto): string {
  if (job.editorState === "CANCELLED") return "Cancelled";
  if (job.editorState === "AVAILABLE") return "Waiting for an editor";
  if (job.editorState === "CLAIMED") return "Claimed by editor";
  if (job.editorState === "DELIVERED") return "Delivered";
  if (job.editorState === "IN_PROGRESS") return "Editing";
  if (job.editorState === "DONE") return "Delivered";
  // A NOT_STARTED row is in this lane only because a named job's claim clock
  // is running (app/api/admin/edit-jobs), wherever the creator put the card.
  if (job.heldReason) return "Waiting for an editor";
  return "Not started";
}

/** Minute precision. Seconds are noise on a queue an admin skims. */
function formatWhen(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** Net editing time, breaks removed. Whole minutes — nothing here needs seconds. */
function formatNetMs(ms: number): string {
  if (ms <= 0) return "—";
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function StatePill({ job }: { job: AdminEditJobDto }) {
  return (
    <span className="whitespace-nowrap rounded-full border border-themed px-2.5 py-1 text-xs font-medium text-themed-muted">
      {stateLabel(job)}
    </span>
  );
}

/** Present only while the editing round trip is unfinished. Copy comes from editor-hold. */
function HeldNote({ reason }: { reason: string }) {
  return (
    <p className="mt-1 text-xs text-[var(--color-warning)]" title={reason}>
      On hold, not publishing yet
    </p>
  );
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
      const res = await fetch(`/api/admin/edit-jobs${qs}`);
      const data = await readAdminApiResponse<{
        jobs: AdminEditJobDto[];
        total: number;
      }>(res);
      setJobs(data?.jobs ?? []);
      setTotal(data?.total ?? 0);
    } catch (err) {
      setJobs([]);
      setError(describeAdminApiError(err));
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <motion.div
      key="edit-jobs"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="space-y-4 rounded-xl border border-themed bg-[var(--surface)] p-6"
    >
      <AdminSectionHeader
        eyebrow="Editors"
        title={<>Edit <em>jobs</em></>}
        description="Named editor posts and public editing requests, including job history. Read only."
        icon={Film}
        accent="blue"
        meta={
          <div className="flex flex-wrap items-center gap-2">
            {jobs !== null && (
              <Badge variant="default" className="tabular-nums">
                <span data-testid="admin-edit-jobs-count">{total}</span>
              </Badge>
            )}
            <AdminSegmented
              options={STATUS_OPTIONS}
              value={status}
              onChange={setStatus}
              ariaLabel="Filter edit jobs by state"
              size="sm"
            />
          </div>
        }
      />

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
        <div data-testid="admin-edit-jobs-table" className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead>
              <tr className="whitespace-nowrap border-b border-themed text-left text-micro font-medium uppercase text-themed-dim">
                <th className="py-2 pr-4">Post</th>
                <th className="w-px py-2 pr-4">State</th>
                <th className="py-2 pr-4">Creator</th>
                <th className="py-2 pr-4">Editor</th>
                <th className="w-px py-2 pr-4">Revisions</th>
                <th className="w-px py-2 pr-4">Edit time</th>
                <th className="w-px py-2 pr-4">Delivered</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr
                  key={job.id}
                  data-testid={`admin-edit-job-row-${job.id}`}
                  className="border-b border-themed last:border-0"
                >
                  <td className="py-2.5 pr-4">
                    <div className="font-medium text-themed">
                      {job.title || "Untitled post"}
                    </div>
                    <div className="text-xs text-themed-dim">
                      {job.scheduledAt ? `Scheduled ${formatWhen(job.scheduledAt)}` : `Requested ${formatWhen(job.createdAt)}`}
                    </div>
                    {job.heldReason && <HeldNote reason={job.heldReason} />}
                  </td>
                  <td className="w-px py-2.5 pr-4">
                    <StatePill job={job} />
                  </td>
                  <td className="py-2.5 pr-4 text-themed-muted">
                    {personLabel(job.creator)}
                  </td>
                  <td className="py-2.5 pr-4 text-themed-muted">
                    {personLabel(job.editor)}
                  </td>
                  <td className="w-px py-2.5 pr-4 tabular-nums text-themed-muted">
                    {job.revisionCount}
                  </td>
                  <td className="w-px whitespace-nowrap py-2.5 pr-4 tabular-nums text-themed-muted">
                    {formatNetMs(job.editNetMs)}
                    {job.breakCount > 0 && (
                      <span
                        className="ml-1 inline-flex items-center gap-0.5 text-xs text-themed-dim"
                        title={`${job.breakCount} break${job.breakCount === 1 ? "" : "s"}`}
                      >
                        <PauseCircle className="h-3 w-3" aria-hidden />
                        {job.breakCount}
                      </span>
                    )}
                  </td>
                  <td className="w-px whitespace-nowrap py-2.5 pr-4 text-themed-dim">
                    {formatWhen(job.deliveredAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </motion.div>
  );
}
