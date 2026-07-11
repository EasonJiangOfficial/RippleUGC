"use client";

/**
 * AdminRevisionStatsCard — "Revision iterations" rollup (owner directive
 * 2026-07-10; amended same day — Ultra is Ripple's own creator offer, not
 * brand-exclusive, so this shows BOTH a by-brand and a by-creator table).
 *
 * Self-contained: fetches its own data from GET /api/admin/ultra/revision-stats
 * and manages its own loading/error state, so mounting it into AdminUltraTab
 * requires no state threaded from the parent (keeps that edit minimal).
 *
 * Card copy deliberately avoids baking "brand" into the title — the source
 * values (VA_BRAND / BRAND_DIRECT) describe the CODE PATH, which is accurate
 * today, but the feature applies to every Ultra creator, brand-sponsored or
 * not.
 */
import { useCallback, useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { AdminSectionHeader } from "./AdminSectionHeader";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

interface RevisionRollupRow {
  id: string;
  name: string;
  totalIterations: number;
  distinctPosts: number;
  avgIterationsPerPost: number;
  lastIterationAt: string;
}

interface RevisionStatsResponse {
  byBrand: RevisionRollupRow[];
  byCreator: RevisionRollupRow[];
}

function RollupTable({
  rows,
  emptyLabel,
  nameHeader,
}: {
  rows: RevisionRollupRow[];
  emptyLabel: string;
  nameHeader: string;
}) {
  if (rows.length === 0) {
    return <p className="text-sm text-themed-muted">{emptyLabel}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-themed text-left text-xs text-themed-muted">
            <th className="py-1.5 pr-3 font-medium">{nameHeader}</th>
            <th className="py-1.5 pr-3 font-medium">Iterations</th>
            <th className="py-1.5 pr-3 font-medium">Posts</th>
            <th className="py-1.5 pr-3 font-medium">Avg / post</th>
            <th className="py-1.5 font-medium">Last</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-themed/50 last:border-0">
              <td className="py-1.5 pr-3 text-themed">{r.name}</td>
              <td className="py-1.5 pr-3 tabular-nums text-themed">{r.totalIterations}</td>
              <td className="py-1.5 pr-3 tabular-nums text-themed-muted">{r.distinctPosts}</td>
              <td className="py-1.5 pr-3 tabular-nums text-themed-muted">
                {r.avgIterationsPerPost.toFixed(2)}
              </td>
              <td className="py-1.5 text-xs text-themed-dim">
                {new Date(r.lastIterationAt).toLocaleDateString()}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdminRevisionStatsCard() {
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [data, setData] = useState<RevisionStatsResponse | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch("/api/admin/ultra/revision-stats");
      const json = await readAdminApiResponse<RevisionStatsResponse>(res);
      if (json) setData(json);
    } catch (e) {
      setErr(describeAdminApiError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="rounded-xl border border-themed bg-[var(--surface)] p-6 space-y-4">
      <AdminSectionHeader
        eyebrow="Ultra managed"
        title={<>Revision <em>iterations</em></>}
        description="How many times a cut got sent back for changes — since counts here started tracking."
        icon={RotateCcw}
        accent="amber"
      />

      {loading ? (
        <p className="text-sm text-themed-muted">Loading…</p>
      ) : err ? (
        <p className="text-sm text-[var(--color-danger)]">{err}</p>
      ) : (
        <div className="space-y-5">
          <div className="space-y-2">
            <p className="text-xs font-medium text-themed-muted">By brand</p>
            <RollupTable
              rows={data?.byBrand ?? []}
              emptyLabel="No brand-driven revisions recorded yet."
              nameHeader="Brand"
            />
          </div>
          <div className="space-y-2 border-t border-themed pt-4">
            <p className="text-xs font-medium text-themed-muted">By creator</p>
            <RollupTable
              rows={data?.byCreator ?? []}
              emptyLabel="No revisions recorded yet."
              nameHeader="Creator"
            />
          </div>
        </div>
      )}
    </div>
  );
}
