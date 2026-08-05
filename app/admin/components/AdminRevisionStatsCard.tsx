"use client";

/**
 * AdminRevisionStatsCard — "Revision iterations" rollup (owner directive
 * 2026-07-10; amended same day — the managed service is Ripple's own creator
 * offer, not brand-exclusive, so this shows BOTH a by-brand and a by-creator
 * table).
 *
 * Self-contained: fetches its own data from GET /api/admin/ultra/revision-stats
 * and manages its own loading/error state, so mounting it into AdminUltraTab
 * requires no state threaded from the parent (keeps that edit minimal).
 *
 * Card copy deliberately avoids baking "brand" into the title — the source
 * values (VA_BRAND / BRAND_DIRECT) describe the CODE PATH, which is accurate
 * today, but the feature applies to every managed creator, brand-sponsored or
 * not.
 */
import { useCallback, useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Table, type TableColumn } from "@/components/ui/Table";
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
    return <p className="text-body-sm text-themed-muted">{emptyLabel}</p>;
  }
  const num = (v: string | number) => (
    <span className="font-mono tabular-nums">{v}</span>
  );
  const columns: ReadonlyArray<TableColumn<RevisionRollupRow>> = [
    { key: "name", header: nameHeader, render: (r) => r.name },
    {
      key: "iterations",
      header: "Iterations",
      align: "right",
      render: (r) => num(r.totalIterations),
    },
    {
      key: "posts",
      header: "Posts",
      align: "right",
      className: "text-themed-muted",
      render: (r) => num(r.distinctPosts),
    },
    {
      key: "avg",
      header: "Avg / post",
      align: "right",
      className: "text-themed-muted",
      render: (r) => num(r.avgIterationsPerPost.toFixed(2)),
    },
    {
      key: "last",
      header: "Last",
      className: "font-mono text-mono-data tabular-nums text-themed-dim",
      render: (r) => new Date(r.lastIterationAt).toLocaleDateString(),
    },
  ];
  return <Table columns={columns} rows={rows} rowKey={(r) => r.id} />;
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
    <Card className="p-5 space-y-4">
      <AdminSectionHeader
        eyebrow="Managed creators"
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
    </Card>
  );
}
