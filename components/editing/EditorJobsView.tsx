"use client";

/**
 * The editor's side of the editing jobs list.
 *
 * It is a FETCH plus a heading. Every decision about order, badges, tint and
 * plain-time lines belongs to `EditingJobsList` and `lib/editing/jobs-list.ts`,
 * shared with the creator's `/editing`. If this file ever grows a rule about
 * what a state means, that rule is in the wrong place: the two surfaces drifting
 * apart is precisely what the shared component exists to prevent.
 */
import { useCallback, useEffect, useState } from "react";
import { EditingJobsList } from "@/components/editing/EditingJobsList";
import type { EditingJobRow } from "@/lib/editing/jobs-list";

export function EditorJobsView() {
  const [rows, setRows] = useState<readonly EditingJobRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/editor/jobs");
      if (!res.ok) throw new Error(`The server answered ${res.status}.`);
      const body = (await res.json()) as { rows?: EditingJobRow[] };
      setRows(body.rows ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4" data-testid="editor-jobs-page">
      <div>
        <h1 className="text-heading-3 text-themed">Jobs</h1>
        <p className="mt-1 max-w-prose text-body-sm text-themed-muted">
          Every job your clients have sent you, with the ones waiting on you at
          the top.
        </p>
      </div>

      <EditingJobsList
        viewer="EDITOR"
        rows={rows}
        loading={loading}
        error={error}
        onRetry={() => void load()}
        emptyTitle="No jobs yet"
        emptyBody="When a client you are assigned to sends clips for editing, the job shows up here with how long it has been waiting."
      />
    </div>
  );
}
