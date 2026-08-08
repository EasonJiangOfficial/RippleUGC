"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { CostQualityBadge, type CostDataQuality } from "./cost-quality-badge";
import { formatCents, formatBytes, formatQuantity, formatMonthLabel, isBeforeCoverage } from "./format";

// ─── API response shapes (mirrors lib/admin/costs-per-user.ts) ─────────────

interface UsageEntry {
  provider: string;
  operation: string;
  model: string;
  unit: string;
  quantity: string;
  quality: CostDataQuality;
}

type MrrBasis = "subscription" | "trial" | "granted" | "none";
type MrrQuality =
  | "billed-exact"
  | "list-price"
  | "legacy-price"
  | "list-price-estimate"
  | "unavailable";

interface CostPerUserRow {
  userId: string;
  name: string | null;
  email: string;
  currentTier: string;
  posts: { qty: number; quality: CostDataQuality };
  storage: { bytes: string; quality: CostDataQuality };
  usage: UsageEntry[];
  estCostCents: number;
  currentMrrCents: number;
  mrrBasis?: MrrBasis;
  /** How well the AMOUNT is known (server: lib/admin/costs-per-user.ts). */
  mrrQuality?: MrrQuality;
  marginCents: number;
}

/**
 * The badge to show on the MARGIN cell, or null for none.
 *
 * Margin is `currentMrrCents - estCostCents`, so it inherits EXACTLY the
 * revenue side's uncertainty. It is badged whenever the revenue figure is not a
 * per-row measurement:
 *   · "list-price-estimate" — a GUESS (no recorded amount, missing/RETIRED
 *     price id). This is the case that produced the owner's few-dollar margins.
 *   · "legacy-price" — a KNOWN cohort price rather than this row's own billed
 *     amount. Not a guess, but the admin should still see where it came from.
 * "billed-exact" and "list-price" are exact for the row, so they add nothing.
 *
 * Optional on the wire, so a stale/cached API response that predates the field
 * degrades to "not flagged" rather than crashing or flagging everything.
 */
function marginRevenueBadge(row: CostPerUserRow): MrrQuality | null {
  if (row.mrrQuality === "list-price-estimate") return "list-price-estimate";
  if (row.mrrQuality === "legacy-price") return "legacy-price";
  return null;
}

/** The margin cell's provenance badge — nothing at all when revenue is exact. */
function MarginRevenueBadge({ row }: { row: CostPerUserRow }) {
  const quality = marginRevenueBadge(row);
  return quality ? <CostQualityBadge quality={quality} /> : null;
}

/**
 * The tier label + a suffix when the tier is shown but NOT backed by real money
 * (PR #898 S1): "MAX (trial)" / "PRO (granted)" so an admin never reads a
 * trial/comp tier as paying revenue. "subscription"/"none"/undefined render the
 * bare tier.
 */
function tierLabel(tier: string, basis: MrrBasis | undefined): string {
  if (basis === "trial") return `${tier} (trial)`;
  if (basis === "granted") return `${tier} (granted)`;
  return tier;
}

/** The single quality badge for the whole API-usage cell — an estimate wins. */
function usageCellQuality(usage: UsageEntry[]): CostDataQuality {
  if (usage.length === 0) return "unavailable";
  return usage.some((u) => u.quality === "metered-estimate") ? "metered-estimate" : "metered";
}

interface TierAverage {
  count: number;
  avgCostCents: number;
  avgMarginCents: number;
}

interface CostsByCategoryCents {
  usageCents: number;
  storageCents: number;
  pfmCents: number;
}

interface CostsPerUserResponse {
  month: string;
  coverageStartsAt: string;
  rows: CostPerUserRow[];
  page: number;
  limit: number;
  totalUsers: number;
  unallocatedCents: number;
  byCategory: CostsByCategoryCents;
  totalsCents: number;
  tierAverages: Record<string, TierAverage>;
}

type SortKey = "estCostCents" | "currentMrrCents" | "marginCents" | "postsQty";
type SortDir = "asc" | "desc";

function currentMonthValue(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function usageSummary(usage: UsageEntry[]): string {
  if (usage.length === 0) return "—";
  return usage
    .map((u) => `${u.provider}/${u.operation}${u.model ? ` (${u.model})` : ""}: ${formatQuantity(u.quantity)} ${u.unit}`)
    .join(" · ");
}

export default function AdminCostsPerUserSection() {
  const [month, setMonth] = useState(currentMonthValue());
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CostsPerUserResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("estCostCents");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  // Stale-response guard: a fast month/page switch can have an EARLIER
  // request resolve AFTER a later one. Only the response matching the
  // request ID issued most recently is ever applied.
  const requestIdRef = useRef(0);

  const fetchPage = useCallback(async (forMonth: string, forPage: number) => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/admin/costs/per-user?month=${encodeURIComponent(forMonth)}&page=${forPage}`,
      );
      if (requestId !== requestIdRef.current) return; // superseded — drop it
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const json = (await res.json()) as CostsPerUserResponse;
      if (requestId !== requestIdRef.current) return; // superseded — drop it
      setData(json);
    } catch (err) {
      if (requestId !== requestIdRef.current) return; // superseded — drop it
      setError(err instanceof Error ? err.message : "Failed to load per-user costs");
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPage(month, page);
  }, [month, page, fetchPage]);

  const handleMonthChange = (next: string) => {
    setMonth(next);
    setPage(1);
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  // Client-side re-sort of the CURRENT page only — the server already sorts
  // the full result set by estCostCents desc for pagination purposes; this
  // lets an admin re-order the visible page by another column without an
  // extra round trip.
  const sortedRows = useMemo(() => {
    if (!data) return [];
    const rows = [...data.rows];
    const value = (r: CostPerUserRow): number => {
      switch (sortKey) {
        case "postsQty":
          return r.posts.qty;
        case "estCostCents":
          return r.estCostCents;
        case "currentMrrCents":
          return r.currentMrrCents;
        case "marginCents":
          return r.marginCents;
      }
    };
    rows.sort((a, b) => (sortDir === "desc" ? value(b) - value(a) : value(a) - value(b)));
    return rows;
  }, [data, sortKey, sortDir]);

  const totalPages = data ? Math.max(1, Math.ceil(data.totalUsers / data.limit)) : 1;
  const showPartialCoverageNotice = data ? isBeforeCoverage(data.month, data.coverageStartsAt) : false;

  return (
    <div className="rounded-xl border border-themed bg-[var(--surface)] p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-mono text-micro uppercase text-themed">
          Per-User Usage &amp; Cost
        </h3>
        <div className="flex items-center gap-2">
          <label htmlFor="cost-dashboard-month" className="text-xs text-themed-dim">
            Month
          </label>
          <input
            id="cost-dashboard-month"
            type="month"
            value={month}
            onChange={(e) => handleMonthChange(e.target.value)}
            className="surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed"
          />
        </div>
      </div>

      {data && (
        <p className="text-xs text-themed-dim">
          Showing {formatMonthLabel(data.month)}. Coverage starts {data.coverageStartsAt} — API
          usage numbers before that date are unavailable (no historical source). PFM $50/mo flat
          fee: {formatCents(data.byCategory.pfmCents)} allocated,{" "}
          {formatCents(data.unallocatedCents)} unallocated this month.
        </p>
      )}

      {showPartialCoverageNotice && (
        <div className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-warning)]">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>
            Selected month is before metering coverage started — API usage figures below are
            unavailable (posts, storage, and revenue are still shown from their own sources).
          </span>
        </div>
      )}

      {loading && !data && (
        <div className="flex items-center justify-center py-12">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={20} className="text-themed-dim" />
        </div>
      )}

      {error && (
        <div className="text-center py-8">
          <AlertCircle className="w-6 h-6 text-[var(--color-danger)] mx-auto mb-2" />
          <p className="text-sm text-[var(--color-danger)]">{error}</p>
          <button
            type="button"
            onClick={() => fetchPage(month, page)}
            className="mt-2 text-xs text-[var(--color-primary)] hover:text-[var(--color-primary)]"
          >
            Retry
          </button>
        </div>
      )}

      {!error && data && data.rows.length === 0 && (
        <p className="text-sm text-themed-dim py-8 text-center">
          No creator usage or revenue recorded for {formatMonthLabel(data.month)}.
        </p>
      )}

      {!error && data && data.rows.length > 0 && (
        <>
          <div className="overflow-x-auto rounded-lg border border-themed">
            <table className="w-full text-sm border-collapse">
              <caption className="sr-only">
                Per-user usage and estimated cost for {formatMonthLabel(data.month)}
              </caption>
              <thead>
                <tr className="border-b border-themed text-left">
                  <th
                    scope="col"
                    className="sticky left-0 z-10 bg-[var(--surface)] px-3 py-2 text-xs font-medium text-themed-dim uppercase tracking-wider whitespace-nowrap"
                  >
                    User
                  </th>
                  <th scope="col" className="px-3 py-2 text-xs font-medium text-themed-dim uppercase tracking-wider whitespace-nowrap">
                    Tier
                  </th>
                  <SortableHeader label="Posts" sortKey="postsQty" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <th scope="col" className="px-3 py-2 text-xs font-medium text-themed-dim uppercase tracking-wider whitespace-nowrap">
                    Storage
                  </th>
                  <th scope="col" className="px-3 py-2 text-xs font-medium text-themed-dim uppercase tracking-wider whitespace-nowrap">
                    API usage
                  </th>
                  <SortableHeader label="Margin" sortKey="marginCents" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableHeader label="MRR" sortKey="currentMrrCents" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <th
                    scope="col"
                    className="sticky right-0 z-10 bg-[var(--surface)] px-3 py-2 text-xs font-medium text-themed-dim uppercase tracking-wider whitespace-nowrap text-right"
                  >
                    <SortButton label="Est. cost" active={sortKey === "estCostCents"} dir={sortDir} onClick={() => toggleSort("estCostCents")} />
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row) => (
                  <tr key={row.userId} className="border-b border-themed last:border-0">
                    <th
                      scope="row"
                      className="sticky left-0 z-10 bg-[var(--surface)] px-3 py-2 text-left font-normal whitespace-nowrap"
                    >
                      <div className="text-themed font-medium">{row.name ?? "—"}</div>
                      <div className="text-themed-dim text-xs">{row.email}</div>
                    </th>
                    <td className="px-3 py-2 text-themed-muted whitespace-nowrap">{tierLabel(row.currentTier, row.mrrBasis)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className="text-themed tabular-nums">{row.posts.qty}</span>{" "}
                      <CostQualityBadge quality={row.posts.quality} />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className="text-themed tabular-nums">{formatBytes(row.storage.bytes)}</span>{" "}
                      <CostQualityBadge quality={row.storage.quality} />
                    </td>
                    <td className="px-3 py-2 max-w-xs">
                      <span className="text-themed-muted text-xs">{usageSummary(row.usage)}</span>{" "}
                      <CostQualityBadge quality={usageCellQuality(row.usage)} />
                    </td>
                    <td
                      className={`px-3 py-2 text-right tabular-nums whitespace-nowrap ${
                        row.marginCents >= 0 ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"
                      }`}
                    >
                      {formatCents(row.marginCents)}{" "}
                      {/* Margin is currentMrrCents - estCostCents, so it
                          inherits the revenue side's uncertainty exactly — the
                          few-dollar margins that exposed this bug were V2
                          list-price revenue minus real cost. Badged only when
                          revenue is not a per-row measurement; the cost side's
                          own estimation is already stated by the "Est. cost"
                          column header. */}
                      <MarginRevenueBadge row={row} />
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap text-themed">
                      {formatCents(row.currentMrrCents)}{" "}
                      {row.mrrQuality && row.mrrQuality !== "unavailable" && (
                        <CostQualityBadge quality={row.mrrQuality} />
                      )}
                    </td>
                    <td className="sticky right-0 z-10 bg-[var(--surface)] px-3 py-2 text-right tabular-nums whitespace-nowrap font-semibold text-themed">
                      {formatCents(row.estCostCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-xs text-themed-dim">
            <span>
              {data.totalUsers} user{data.totalUsers === 1 ? "" : "s"} · page {data.page} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2 py-1 rounded-lg border border-themed disabled:opacity-40 hover:text-themed transition-colors"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2 py-1 rounded-lg border border-themed disabled:opacity-40 hover:text-themed transition-colors"
              >
                Next
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function SortableHeader({
  label,
  sortKey,
  activeKey,
  dir,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  activeKey: SortKey;
  dir: SortDir;
  onSort: (key: SortKey) => void;
}) {
  return (
    <th
      scope="col"
      className="px-3 py-2 text-xs font-medium text-themed-dim uppercase tracking-wider whitespace-nowrap text-right"
    >
      <SortButton label={label} active={activeKey === sortKey} dir={dir} onClick={() => onSort(sortKey)} />
    </th>
  );
}

function SortButton({
  label,
  active,
  dir,
  onClick,
}: {
  label: string;
  active: boolean;
  dir: SortDir;
  onClick: () => void;
}) {
  const Icon = active ? (dir === "desc" ? ArrowDown : ArrowUp) : ArrowUpDown;
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 hover:text-themed transition-colors rounded"
      aria-pressed={active}
    >
      {label}
      <Icon className="w-3 h-3" />
    </button>
  );
}
