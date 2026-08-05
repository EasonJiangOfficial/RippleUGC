"use client";

/**
 * /admin/leads — managed-service application leads. Admin-gated by middleware
 * (/admin/*). Lists submissions from the apply modal, newest first, with a
 * qualified badge so the team can prioritise follow-up.
 */
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Table, type TableColumn } from "@/components/ui/Table";

interface Lead {
  id: string;
  email: string;
  monthlyRevenue: number;
  deals: number;
  videosPerDay: number;
  qualified: boolean;
  createdAt: string;
}

export default function AdminLeadsPage() {
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/ultra-leads")
      .then((r) => {
        if (!r.ok) throw new Error("Failed to load leads");
        return r.json();
      })
      .then((d: { leads: Lead[] }) => setLeads(d.leads))
      .catch((e) => setError(e instanceof Error ? e.message : "Error"));
  }, []);

  const money = (n: number) => `$${n.toLocaleString("en-US")}`;
  const date = (s: string) =>
    new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  const qualifiedCount = leads?.filter((l) => l.qualified).length ?? 0;

  const columns: ReadonlyArray<TableColumn<Lead>> = [
    { key: "email", header: "Email", render: (l) => <span className="text-themed">{l.email}</span> },
    {
      key: "revenue",
      header: "Monthly rev",
      align: "right",
      render: (l) => (
        <span className="font-mono tabular-nums text-themed">{money(l.monthlyRevenue)}</span>
      ),
    },
    {
      key: "deals",
      header: "Deals",
      align: "right",
      render: (l) => (
        <span className="font-mono tabular-nums text-themed-muted">{l.deals}</span>
      ),
    },
    {
      key: "videos",
      header: "Videos/day",
      align: "right",
      render: (l) => (
        <span className="font-mono tabular-nums text-themed-muted">{l.videosPerDay}</span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (l) => (
        <span
          className={`inline-flex items-center gap-1.5 font-mono text-micro uppercase ${
            l.qualified ? "text-[var(--color-success)]" : "text-themed-muted"
          }`}
        >
          <span className="h-[7px] w-[7px] shrink-0 bg-current" aria-hidden />
          {l.qualified ? "Qualified" : "Below bar"}
        </span>
      ),
    },
    {
      key: "applied",
      header: "Applied",
      render: (l) => (
        <span className="font-mono text-mono-data tabular-nums text-themed-muted">
          {date(l.createdAt)}
        </span>
      ),
    },
  ];

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <PageHeader
        className="mb-6"
        title="Managed Creator Leads"
        description={`Applications to the managed creator service.${
          leads ? ` ${qualifiedCount} of ${leads.length} qualified.` : ""
        }`}
      />

      {error && (
        <div className="border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-4 text-body-sm text-[var(--color-danger)]">
          {error}
        </div>
      )}

      {!leads && !error && <p className="text-body-sm text-themed-dim">Loading…</p>}

      {leads && leads.length === 0 && (
        <p className="text-body-sm text-themed-dim">No applications yet.</p>
      )}

      {leads && leads.length > 0 && (
        <Table columns={columns} rows={leads} rowKey={(l) => l.id} />
      )}
    </div>
  );
}
