"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * /admin/escrow — all-brands escrow overview (spec §4.4, U6).
 * Admin-gated by middleware (/admin/*), same as /admin/leads, /admin/portfolios.
 *
 * Shows every brand's tri-bucket balance, the escrowEnabled rollout toggle
 * (spec §6/D3 — the per-brand canary lever), recent ledger activity across
 * all brands, and a held-cycles section (currently always empty — HELD is a
 * PayCycleStatus value owned by the sibling U3 unit, which is NOT a
 * dependency of U6; the section is wired now so it lights up the moment U3
 * ships without another UI change).
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { RefreshCw, ChevronRight, Lock } from "lucide-react";
import { readAdminApiResponse, describeAdminApiError } from "@/lib/admin/api-fetch";
import { formatUsd, formatDateTime, EntryTypeBadge, StatusBadge } from "./components/format";
import { ProposalQueue, type ProposalRow } from "./components/ProposalQueue";
import { Toggle } from "@/components/ui/Toggle";

interface EscrowAccountSummary {
  id: string;
  currency: string;
  availableCents: number;
  pendingCents: number;
  reservedCents: number;
  lifetimeDepositedCents: number;
  lifetimePaidOutCents: number;
  status: "ACTIVE" | "FROZEN";
  updatedAt: string;
}

interface BrandRow {
  id: string;
  email: string;
  brandName: string;
  escrowEnabled: boolean;
  createdAt: string;
  account: EscrowAccountSummary | null;
}

interface ActivityRow {
  id: string;
  brandId: string;
  brandName: string;
  type: string;
  amountCents: number;
  balanceAfterCents: number;
  memo: string | null;
  refType: string | null;
  refId: string | null;
  createdById: string | null;
  createdAt: string;
}

interface OverviewResponse {
  brands: BrandRow[];
  recentActivity: ActivityRow[];
  proposals: ProposalRow[];
  heldCycles: unknown[];
}

export function AdminEscrowOverview({ embedded = false }: { embedded?: boolean }) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch("/api/admin/escrow");
      const body = await readAdminApiResponse<OverviewResponse>(res);
      if (body) setData(body);
    } catch (err) {
      setError(describeAdminApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleEscrow = async (brandId: string, next: boolean) => {
    setTogglingId(brandId);
    setError(null);
    // Optimistic flip so the toggle feels immediate; reconciled by the
    // reload below (or rolled back on failure).
    setData((prev) =>
      prev
        ? {
            ...prev,
            brands: prev.brands.map((b) =>
              b.id === brandId ? { ...b, escrowEnabled: next } : b,
            ),
          }
        : prev,
    );
    try {
      const res = await fetch(`/api/admin/escrow/${brandId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escrowEnabled: next }),
      });
      await readAdminApiResponse(res);
    } catch (err) {
      setError(describeAdminApiError(err));
      await load(); // roll back to server truth
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <div className={embedded ? "space-y-6" : "mx-auto max-w-6xl px-4 py-8"}>
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-heading-3 text-themed">Escrow</h1>
          <p className="mt-1 text-sm text-themed-muted">
            Fund-first brand escrow: balances, rollout, and ledger activity across every brand.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            void load();
          }}
          className="flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-sm font-medium text-themed-muted hover:text-themed"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {error && (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] p-3 text-sm text-[var(--color-danger)]">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="flex justify-center py-16">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-dim" />
        </div>
      ) : data ? (
        <div className="space-y-8">
          {/* ── Brands table ─────────────────────────────────────────── */}
          <section>
            <h2 className="mb-2 text-micro uppercase text-themed-dim">
              Brands ({data.brands.length})
            </h2>
            <div className="overflow-x-auto rounded-xl border border-themed">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[var(--border-strong)] text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                  <tr>
                    <th className="px-4 py-3">Brand</th>
                    <th className="px-4 py-3">Escrow</th>
                    <th className="px-4 py-3 text-right">Available</th>
                    <th className="px-4 py-3 text-right">Pending</th>
                    <th className="px-4 py-3 text-right">Reserved</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {data.brands.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-themed-dim">
                        No brand accounts found.
                      </td>
                    </tr>
                  )}
                  {data.brands.map((b) => (
                    <tr key={b.id} className="border-b border-themed/50 last:border-0">
                      <td className="px-4 py-3">
                        <Link
                          href={`/admin/escrow/${b.id}`}
                          className="font-medium text-themed hover:underline"
                        >
                          {b.brandName}
                        </Link>
                        <p className="text-xs text-themed-dim">{b.email}</p>
                      </td>
                      <td className="px-4 py-3">
                        {/* The shared switch, not a private copy. This WAS a
                            fourth re-implementation whose OFF state was a
                            `bg-white` thumb on `--surface-secondary` with no
                            ring — on a near-white Day card that is a knob you
                            cannot see on a track you cannot see, i.e. no
                            visible control at all. `components/ui/Toggle`
                            carries the ring that gives the off state an edge,
                            and the same geometry every other toggle uses. */}
                        <Toggle
                          checked={b.escrowEnabled}
                          onChange={(next) => toggleEscrow(b.id, next)}
                          disabled={togglingId === b.id}
                          tone="emerald"
                          ariaLabel={`Escrow for ${b.brandName}`}
                        />
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-themed">
                        {b.account ? formatUsd(b.account.availableCents) : "—"}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-themed-muted">
                        {b.account ? formatUsd(b.account.pendingCents) : "—"}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-themed-muted">
                        {b.account ? formatUsd(b.account.reservedCents) : "—"}
                      </td>
                      <td className="px-4 py-3">
                        {b.account ? (
                          <StatusBadge status={b.account.status} />
                        ) : (
                          <span className="text-xs text-themed-dim">no account</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link href={`/admin/escrow/${b.id}`}>
                          <ChevronRight className="h-4 w-4 text-themed-dim" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* ── Proposal queue (H12) ────────────────────────────────── */}
          <section>
            <h2 className="mb-2 text-micro uppercase text-themed-dim">
              Pending proposals ({data.proposals.length})
            </h2>
            <ProposalQueue
              proposals={data.proposals}
              onResolved={() => void load()}
              emptyLabel="No adjustments or unfreezes are waiting on a second admin."
            />
          </section>

          {/* ── Held cycles ──────────────────────────────────────────── */}
          <section>
            <h2 className="mb-2 text-micro uppercase text-themed-dim">
              Held cycles
            </h2>
            <div className="rounded-xl border border-themed p-4 text-sm text-themed-dim">
              {data.heldCycles.length === 0 ? (
                <p className="flex items-center gap-2">
                  <Lock className="h-4 w-4" />
                  No cycles are currently held for insufficient escrow funding.
                </p>
              ) : (
                <p>{data.heldCycles.length} held cycle(s).</p>
              )}
            </div>
          </section>

          {/* ── Recent ledger activity (all brands) ─────────────────── */}
          <section>
            <h2 className="mb-2 text-micro uppercase text-themed-dim">
              Recent ledger activity
            </h2>
            <div className="overflow-x-auto rounded-xl border border-themed">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[var(--border-strong)] text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                  <tr>
                    <th className="px-4 py-3">Brand</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3 text-right">Balance after</th>
                    <th className="px-4 py-3">Memo</th>
                    <th className="px-4 py-3">When</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recentActivity.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-themed-dim">
                        No ledger activity yet.
                      </td>
                    </tr>
                  )}
                  {data.recentActivity.map((e) => (
                    <tr key={e.id} className="border-b border-themed/50 last:border-0">
                      <td className="px-4 py-3">
                        <Link
                          href={`/admin/escrow/${e.brandId}`}
                          className="text-themed hover:underline"
                        >
                          {e.brandName}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <EntryTypeBadge type={e.type} />
                      </td>
                      <td
                        className={`px-4 py-3 text-right tabular-nums ${
                          e.amountCents >= 0 ? "text-[var(--color-success)]" : "text-themed"
                        }`}
                      >
                        {e.amountCents >= 0 ? "+" : ""}
                        {formatUsd(e.amountCents)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-themed-muted">
                        {formatUsd(e.balanceAfterCents)}
                      </td>
                      <td className="max-w-xs truncate px-4 py-3 text-themed-muted" title={e.memo ?? ""}>
                        {e.memo ?? "—"}
                      </td>
                      <td className="px-4 py-3 text-themed-dim">{formatDateTime(e.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
