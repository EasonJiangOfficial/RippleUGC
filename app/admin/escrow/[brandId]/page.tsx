"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * /admin/escrow/[brandId] — per-brand drill-in ledger view + the audited
 * manual adjustment tool (spec §4.4, U6). Admin-gated by middleware.
 */
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { readAdminApiResponse, describeAdminApiError } from "@/lib/admin/api-fetch";
import { formatUsd, formatDateTime, EntryTypeBadge, StatusBadge } from "../components/format";
import { AdjustmentPanel } from "../components/AdjustmentPanel";
import { FreezeControls } from "../components/FreezeControls";
import { DebtPanel, type OpenDebtRow } from "../components/DebtPanel";
import { ProposalQueue, type ProposalRow } from "../components/ProposalQueue";

interface EscrowAccountDetail {
  id: string;
  currency: string;
  availableCents: number;
  pendingCents: number;
  reservedCents: number;
  lifetimeDepositedCents: number;
  lifetimePaidOutCents: number;
  outstandingDebtCents: number;
  status: "ACTIVE" | "FROZEN";
  version: number;
  createdAt: string;
  updatedAt: string;
}

interface LedgerEntry {
  id: string;
  type: string;
  amountCents: number;
  balanceAfterCents: number;
  refType: string | null;
  refId: string | null;
  memo: string | null;
  createdById: string | null;
  createdAt: string;
}

interface BrandDetailResponse {
  brand: {
    id: string;
    email: string;
    brandName: string;
    escrowEnabled: boolean;
    createdAt: string;
  };
  account: EscrowAccountDetail | null;
  ledger: { rows: LedgerEntry[]; total: number; limit: number; offset: number };
  proposals: ProposalRow[];
  openDebts: OpenDebtRow[];
}

const PAGE_SIZE = 50;

export default function AdminEscrowBrandDetailPage() {
  const params = useParams<{ brandId: string }>();
  const brandId = params.brandId;

  const [data, setData] = useState<BrandDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [offset, setOffset] = useState(0);

  const load = useCallback(
    async (nextOffset = offset) => {
      setError(null);
      try {
        const res = await fetch(
          `/api/admin/escrow/${brandId}?limit=${PAGE_SIZE}&offset=${nextOffset}`,
        );
        const body = await readAdminApiResponse<BrandDetailResponse>(res);
        if (body) setData(body);
      } catch (err) {
        setError(describeAdminApiError(err));
      } finally {
        setLoading(false);
      }
    },
    [brandId, offset],
  );

  useEffect(() => {
    void load(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandId]);

  if (loading && !data) {
    return (
      <div className="flex justify-center py-24">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-dim" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-4 text-sm text-[var(--color-danger)]">
          {error}
        </div>
      </div>
    );
  }

  if (!data) return null;

  const { brand, account, ledger } = data;
  const hasMore = ledger.offset + ledger.rows.length < ledger.total;
  const hasPrev = ledger.offset > 0;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <Link
        href="/admin/escrow"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-themed-muted hover:text-themed"
      >
        <ArrowLeft className="h-4 w-4" />
        All brands
      </Link>

      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-themed">{brand.brandName}</h1>
          <p className="mt-1 text-sm text-themed-muted">{brand.email}</p>
        </div>
        <div className="flex items-start gap-4">
          <div className="text-right">
            <p className="text-xs uppercase tracking-wide text-themed-dim">Escrow rollout</p>
            <p
              className={`text-sm font-semibold ${
                brand.escrowEnabled ? "text-[var(--color-success)]" : "text-themed-muted"
              }`}
            >
              {brand.escrowEnabled ? "Enabled" : "Not enabled"}
            </p>
          </div>
          {account && (
            <FreezeControls
              brandId={brandId}
              status={account.status}
              outstandingDebtCents={account.outstandingDebtCents}
              onChanged={() => void load(offset)}
            />
          )}
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-3 text-sm text-[var(--color-danger)]">
          {error}
        </div>
      )}

      {/* ── Tri-bucket balances ────────────────────────────────────────── */}
      {account ? (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <BalanceTile label="Available" cents={account.availableCents} emphasis />
          <BalanceTile label="Pending" cents={account.pendingCents} />
          <BalanceTile label="Reserved" cents={account.reservedCents} />
          <div className="rounded-xl border border-themed p-3">
            <p className="text-xs uppercase tracking-wide text-themed-dim">Status</p>
            <div className="mt-1">
              <StatusBadge status={account.status} />
            </div>
          </div>
        </div>
      ) : (
        <div className="mb-6 rounded-xl border border-themed p-4 text-sm text-themed-dim">
          No escrow account has been created for this brand yet (created lazily on first
          deposit or manual adjustment).
        </div>
      )}

      {account && (
        <div className="mb-6 flex gap-6 text-xs text-themed-dim">
          <span>Lifetime deposited: {formatUsd(account.lifetimeDepositedCents)}</span>
          <span>Lifetime paid out: {formatUsd(account.lifetimePaidOutCents)}</span>
          <span>Last updated: {formatDateTime(account.updatedAt)}</span>
        </div>
      )}

      {/* ── Outstanding brand debt (H12) ─────────────────────────────── */}
      <DebtPanel
        brandId={brandId}
        debts={data.openDebts}
        onRepaid={() => {
          setOffset(0);
          void load(0);
        }}
      />

      {/* ── Manual adjustment (break-glass) ───────────────────────────── */}
      <section className="mb-8">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-themed-dim">
          Manual adjustment
        </h2>
        <AdjustmentPanel
          brandId={brandId}
          brandName={brand.brandName}
          onPosted={() => {
            setOffset(0);
            void load(0);
          }}
        />
      </section>

      {/* ── Pending proposals for this brand (H12) ──────────────────── */}
      {data.proposals.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-themed-dim">
            Pending proposals ({data.proposals.length})
          </h2>
          <ProposalQueue
            proposals={data.proposals}
            showBrand={false}
            onResolved={() => {
              setOffset(0);
              void load(0);
            }}
          />
        </section>
      )}

      {/* ── Ledger ─────────────────────────────────────────────────────── */}
      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-themed-dim">
          Ledger ({ledger.total})
        </h2>
        <div className="overflow-x-auto rounded-xl border border-themed">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-[var(--border-strong)] font-mono text-micro uppercase text-themed-muted">
              <tr>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3 text-right">Balance after</th>
                <th className="px-4 py-3">Memo</th>
                <th className="px-4 py-3">Reference</th>
                <th className="px-4 py-3">By</th>
                <th className="px-4 py-3">When</th>
              </tr>
            </thead>
            <tbody>
              {ledger.rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-themed-dim">
                    No ledger entries yet.
                  </td>
                </tr>
              )}
              {ledger.rows.map((e) => (
                <tr key={e.id} className="border-b border-themed/50 last:border-0">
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
                  <td className="px-4 py-3 text-xs text-themed-dim">
                    {e.refType ? `${e.refType}${e.refId ? ` · ${e.refId.slice(0, 8)}…` : ""}` : "—"}
                  </td>
                  <td className="px-4 py-3 text-xs text-themed-dim">
                    {e.createdById ? `admin ${e.createdById.slice(0, 8)}…` : "system"}
                  </td>
                  <td className="px-4 py-3 text-themed-dim">{formatDateTime(e.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {(hasPrev || hasMore) && (
          <div className="mt-3 flex items-center justify-between text-sm">
            <button
              type="button"
              disabled={!hasPrev}
              onClick={() => {
                const next = Math.max(0, ledger.offset - PAGE_SIZE);
                setOffset(next);
                void load(next);
              }}
              className="rounded-lg border border-themed px-3 py-1.5 text-themed-muted disabled:opacity-40"
            >
              Newer
            </button>
            <span className="text-themed-dim">
              {ledger.offset + 1}–{Math.min(ledger.offset + ledger.rows.length, ledger.total)} of{" "}
              {ledger.total}
            </span>
            <button
              type="button"
              disabled={!hasMore}
              onClick={() => {
                const next = ledger.offset + PAGE_SIZE;
                setOffset(next);
                void load(next);
              }}
              className="rounded-lg border border-themed px-3 py-1.5 text-themed-muted disabled:opacity-40"
            >
              Older
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

function BalanceTile({
  label,
  cents,
  emphasis,
}: {
  label: string;
  cents: number;
  emphasis?: boolean;
}) {
  return (
    <div className="rounded-xl border border-themed p-3">
      <p className="text-xs uppercase tracking-wide text-themed-dim">{label}</p>
      <p className={`mt-1 tabular-nums ${emphasis ? "text-xl font-bold text-themed" : "text-lg font-semibold text-themed-muted"}`}>
        {formatUsd(cents)}
      </p>
    </div>
  );
}
