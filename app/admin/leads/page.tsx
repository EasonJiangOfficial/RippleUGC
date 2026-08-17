"use client";

/**
 * /admin/leads — Ultra application leads. Admin-gated by middleware (/admin/*).
 * Lists submissions from the "Apply for Ultra" modal, newest first, with a
 * qualified badge so the team can prioritise follow-up.
 */
import { useEffect, useState } from "react";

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

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-themed">Ultra Leads</h1>
        <p className="mt-1 text-sm text-themed-muted">
          Applications from the &quot;Apply for Ultra&quot; modal.
          {leads ? ` ${qualifiedCount} of ${leads.length} qualified.` : ""}
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-4 text-sm text-[var(--color-danger)]">
          {error}
        </div>
      )}

      {!leads && !error && <p className="text-sm text-themed-dim">Loading…</p>}

      {leads && leads.length === 0 && (
        <p className="text-sm text-themed-dim">No applications yet.</p>
      )}

      {leads && leads.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-themed">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-themed text-xs uppercase tracking-wider text-themed-dim">
              <tr>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3 text-right">Monthly rev</th>
                <th className="px-4 py-3 text-right">Deals</th>
                <th className="px-4 py-3 text-right">Videos/day</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Applied</th>
              </tr>
            </thead>
            <tbody>
              {leads.map((l) => (
                <tr key={l.id} className="border-b border-themed/50 last:border-0">
                  <td className="px-4 py-3 text-themed">{l.email}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-themed">{money(l.monthlyRevenue)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-themed-muted">{l.deals}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-themed-muted">{l.videosPerDay}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                        l.qualified
                          ? "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
                          : "bg-[color-mix(in_srgb,var(--elevated)_15%,transparent)] text-themed-muted"
                      }`}
                    >
                      {l.qualified ? "Qualified" : "Below bar"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-themed-dim">{date(l.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
