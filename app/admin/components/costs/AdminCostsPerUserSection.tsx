"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowDown, ArrowUp, ArrowUpDown, Calendar } from "lucide-react";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { CostQualityBadge, type CostDataQuality } from "./cost-quality-badge";
import {
  formatCents,
  formatBytes,
  formatQuantity,
  formatMonthLabel,
  formatDateShort,
  isBeforeCoverage,
} from "./format";
import {
  isSortKey,
  isSortDir,
  defaultDirFor,
  DEFAULT_SORT_KEY,
  DEFAULT_SORT_DIR,
  type SortKey,
  type SortDir,
} from "@/lib/admin/costs-per-user-sort";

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
  communities: string[];
  brands: string[];
  posts: { qty: number; quality: CostDataQuality };
  storage: { bytes: string; quality: CostDataQuality };
  usage: UsageEntry[];
  usageCostCents: number;
  estCostCents: number;
  currentMrrCents: number;
  mrrBasis?: MrrBasis;
  /** How well the AMOUNT is known (server: lib/admin/costs-per-user.ts). */
  mrrQuality?: MrrQuality;
  marginCents: number;
  lastActiveAt: string | null;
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
  orgs: { communities: string[]; brands: string[] };
  selectionCostCents: number;
  selectionMrrCents: number;
}

function currentMonthValue(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Sort + filter state is kept in the URL (`?costSort=&costDir=&costCommunity=
 * &costBrand=`) so a refresh — or a link pasted to someone else — lands on the
 * same view. Read/written with the native History API rather than
 * `router.replace`: App Router supports `history.replaceState` for shallow URL
 * updates, and it avoids re-rendering the whole admin tree (and racing
 * `useAdminTab`) on every header click.
 */
function initialParam<T>(param: string, guard: (v: unknown) => v is T, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  const raw = new URLSearchParams(window.location.search).get(param);
  return guard(raw) ? raw : fallback;
}

const isString = (v: unknown): v is string => typeof v === "string";

/** The cell text for a creator's org affiliations: primary, plus a "+N" tail. */
function orgLabel(names: string[]): string {
  if (names.length === 0) return "—";
  const [primary, ...rest] = names;
  return rest.length > 0 ? `${primary} +${rest.length}` : primary;
}

interface TableQuery {
  month: string;
  page: number;
  sortKey: SortKey;
  sortDir: SortDir;
  community: string;
  brand: string;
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
  const [sortKey, setSortKey] = useState<SortKey>(() =>
    initialParam("costSort", isSortKey, DEFAULT_SORT_KEY),
  );
  const [sortDir, setSortDir] = useState<SortDir>(() =>
    initialParam("costDir", isSortDir, DEFAULT_SORT_DIR),
  );
  const [community, setCommunity] = useState<string>(() =>
    initialParam("costCommunity", isString, ""),
  );
  const [brand, setBrand] = useState<string>(() => initialParam("costBrand", isString, ""));

  // Stale-response guard: a fast month/page switch can have an EARLIER
  // request resolve AFTER a later one. Only the response matching the
  // request ID issued most recently is ever applied.
  const requestIdRef = useRef(0);

  const fetchPage = useCallback(async (query: TableQuery) => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        month: query.month,
        page: String(query.page),
        sort: query.sortKey,
        dir: query.sortDir,
      });
      if (query.community) params.set("community", query.community);
      if (query.brand) params.set("brand", query.brand);
      const res = await fetch(`/api/admin/costs/per-user?${params.toString()}`);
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

  const query: TableQuery = { month, page, sortKey, sortDir, community, brand };

  useEffect(() => {
    fetchPage({ month, page, sortKey, sortDir, community, brand });
  }, [month, page, sortKey, sortDir, community, brand, fetchPage]);

  // Mirror sort + filter into the URL so the view survives a refresh. Defaults
  // are REMOVED rather than written, keeping a plain /admin?tab=costs clean.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const sync = (name: string, value: string, fallback: string) => {
      if (value === fallback) params.delete(name);
      else params.set(name, value);
    };
    sync("costSort", sortKey, DEFAULT_SORT_KEY);
    sync("costDir", sortDir, DEFAULT_SORT_DIR);
    sync("costCommunity", community, "");
    sync("costBrand", brand, "");
    const search = params.toString();
    window.history.replaceState(
      null,
      "",
      search.length > 0 ? `${window.location.pathname}?${search}` : window.location.pathname,
    );
  }, [sortKey, sortDir, community, brand]);

  const handleMonthChange = (next: string) => {
    setMonth(next);
    setPage(1);
  };

  // Filtering, like sorting, happens on the SERVER over the whole candidate
  // set — so the subtotal below is the org's real total, not the sum of one
  // page. Any filter change goes back to page 1.
  const handleCommunityChange = (next: string) => {
    setCommunity(next);
    setPage(1);
  };

  const handleBrandChange = (next: string) => {
    setBrand(next);
    setPage(1);
  };

  // Sorting is a SERVER concern (see lib/admin/costs-per-user-sort.ts): the
  // whole candidate set is ordered before the page slice, so "top spender"
  // means top overall, not top of whichever 20 rows happen to be loaded.
  // Changing the sort therefore refetches and returns to page 1.
  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(defaultDirFor(key));
    }
    setPage(1);
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.totalUsers / data.limit)) : 1;
  const showPartialCoverageNotice = data ? isBeforeCoverage(data.month, data.coverageStartsAt) : false;

  return (
    <div className="rounded-xl border border-themed bg-[var(--surface)] p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-mono text-micro uppercase text-themed">
          Per-User Usage &amp; Cost
        </h3>
        {/* Each label stays glued to its own control when the row wraps —
            otherwise at 390px a label orphans onto the previous line and
            appears to caption the wrong field. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex items-center gap-2">
            <label htmlFor="cost-dashboard-community" className="text-xs text-themed-dim">
              Community
            </label>
            <select
              id="cost-dashboard-community"
              value={community}
              onChange={(e) => handleCommunityChange(e.target.value)}
              className="surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed max-w-[10rem] focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
            >
              <option value="">All communities</option>
              {data?.orgs.communities.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="cost-dashboard-brand" className="text-xs text-themed-dim">
              Brand
            </label>
            <select
              id="cost-dashboard-brand"
              value={brand}
              onChange={(e) => handleBrandChange(e.target.value)}
              className="surface-secondary border border-themed rounded-lg px-2.5 py-1.5 text-sm text-themed max-w-[10rem] focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
            >
              <option value="">All brands</option>
              {data?.orgs.brands.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-themed-dim">Month</span>
            <DateTimePicker
              value={`${month}-01T00:00`}
              onChange={(next) => handleMonthChange(next.slice(0, 7))}
              dateOnly
              allowPast
              size="sm"
              triggerAriaLabel="Month"
              className="surface-secondary border-themed min-w-[10.5rem]"
              triggerContent={
                <>
                  <Calendar className="w-3 h-3 shrink-0 text-themed-dim" />
                  <span className="flex-1 truncate">{formatMonthLabel(month)}</span>
                </>
              }
            />
          </div>
        </div>
      </div>

      {/* The headline answer to "what is this community/brand costing me":
          summed over every matching user, not just the visible page. */}
      {data && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 rounded-lg surface-secondary border border-themed px-3 py-2.5">
          <span className="text-xs text-themed-dim">
            {community || brand
              ? `${[community, brand].filter(Boolean).join(" · ")}: ${data.totalUsers} user${
                  data.totalUsers === 1 ? "" : "s"
                }`
              : `All users: ${data.totalUsers} user${data.totalUsers === 1 ? "" : "s"}`}
          </span>
          <span className="flex items-baseline gap-4 text-sm">
            <span className="text-themed-dim text-xs uppercase tracking-wider">Est. cost</span>
            <span className="font-semibold tabular-nums text-themed">
              {formatCents(data.selectionCostCents)}
            </span>
            <span className="text-themed-dim text-xs uppercase tracking-wider">MRR</span>
            <span className="font-semibold tabular-nums text-[var(--color-success)]">
              {formatCents(data.selectionMrrCents)}
            </span>
          </span>
        </div>
      )}

      {data && (
        <p className="text-xs text-themed-dim">
          Showing {formatMonthLabel(data.month)}. Coverage starts {data.coverageStartsAt}. API
          usage numbers before that date are unavailable (no historical source). PFM $50/mo flat
          fee: {formatCents(data.byCategory.pfmCents)} allocated,{" "}
          {formatCents(data.unallocatedCents)} unallocated this month (platform-wide, not narrowed
          by the filters above).
        </p>
      )}

      {showPartialCoverageNotice && (
        <div className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-warning)]">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>
            Selected month is before metering coverage started. API usage figures below are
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
            onClick={() => fetchPage(query)}
            className="mt-2 text-xs text-[var(--color-primary)] hover:text-[var(--color-primary)]"
          >
            Retry
          </button>
        </div>
      )}

      {!error && data && data.rows.length === 0 && (
        <p className="text-sm text-themed-dim py-8 text-center">
          {community || brand
            ? `No creator activity for ${[community, brand].filter(Boolean).join(" · ")} in ${formatMonthLabel(data.month)}.`
            : `No creator usage or revenue recorded for ${formatMonthLabel(data.month)}.`}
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
                  <SortableHeader label="User" sortKey="user" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="left" sticky="left" />
                  <SortableHeader label="Community" sortKey="community" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="left" />
                  <SortableHeader label="Brand" sortKey="brand" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="left" />
                  <SortableHeader label="Tier" sortKey="tier" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="left" />
                  <SortableHeader label="Posts" sortKey="posts" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableHeader label="Storage" sortKey="storage" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableHeader
                    label="API cost"
                    sortKey="usageCost"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                    title="The AI/API slice of the total on the right. Ranked by its costed value: raw metered quantities are in mixed units (tokens, seconds, requests) and cannot be summed."
                  />
                  <SortableHeader label="Last active" sortKey="lastActive" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableHeader label="Margin" sortKey="margin" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableHeader label="MRR" sortKey="mrr" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableHeader
                    label="Est. total cost"
                    sortKey="cost"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                    sticky="right"
                    title="What this user costs: API + storage + their share of the PFM flat fee. This is the figure the selection subtotal above sums."
                  />
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.userId} className="border-b border-themed last:border-0">
                    <th
                      scope="row"
                      className="sticky left-0 z-10 bg-[var(--surface)] px-3 py-2 text-left font-normal whitespace-nowrap"
                    >
                      <div className="text-themed font-medium">{row.name ?? "—"}</div>
                      <div className="text-themed-dim text-xs">{row.email}</div>
                    </th>
                    <td
                      className="px-3 py-2 text-themed-muted whitespace-nowrap max-w-[12rem] truncate"
                      title={row.communities.join(", ") || undefined}
                    >
                      {orgLabel(row.communities)}
                    </td>
                    <td
                      className="px-3 py-2 text-themed-muted whitespace-nowrap max-w-[12rem] truncate"
                      title={row.brands.join(", ") || undefined}
                    >
                      {orgLabel(row.brands)}
                    </td>
                    <td className="px-3 py-2 text-themed-muted whitespace-nowrap">{tierLabel(row.currentTier, row.mrrBasis)}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-right">
                      <span className="text-themed tabular-nums">{row.posts.qty}</span>{" "}
                      <CostQualityBadge quality={row.posts.quality} />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-right">
                      <span className="text-themed tabular-nums">{formatBytes(row.storage.bytes)}</span>{" "}
                      <CostQualityBadge quality={row.storage.quality} />
                    </td>
                    <td className="px-3 py-2 max-w-xs">
                      <div className="whitespace-nowrap">
                        <span className="text-themed tabular-nums">{formatCents(row.usageCostCents)}</span>{" "}
                        <CostQualityBadge quality={usageCellQuality(row.usage)} />
                      </div>
                      <div className="text-themed-dim text-xs truncate" title={usageSummary(row.usage)}>
                        {usageSummary(row.usage)}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-themed-muted whitespace-nowrap text-right tabular-nums">
                      {formatDateShort(row.lastActiveAt)}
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

/**
 * A sortable column header.
 *
 * The BUTTON fills the whole `<th>` (the cell has no padding of its own), so
 * the entire header cell is the click target rather than just the few pixels
 * of the label. It stays a real `<button>`, so Tab/Enter/Space work for free —
 * and `aria-sort` on the cell is what announces the active column and its
 * direction to assistive tech (the arrow icon carries the same meaning
 * visually: solid + brightened when active, faint when not).
 */
function SortableHeader({
  label,
  sortKey,
  activeKey,
  dir,
  onSort,
  align = "right",
  sticky,
  title,
}: {
  label: string;
  sortKey: SortKey;
  activeKey: SortKey;
  dir: SortDir;
  onSort: (key: SortKey) => void;
  align?: "left" | "right";
  sticky?: "left" | "right";
  title?: string;
}) {
  const active = activeKey === sortKey;
  const Icon = active ? (dir === "desc" ? ArrowDown : ArrowUp) : ArrowUpDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === "desc" ? "descending" : "ascending") : "none"}
      title={title}
      className={`p-0 text-xs font-medium uppercase tracking-wider whitespace-nowrap ${
        sticky ? `sticky ${sticky === "left" ? "left-0" : "right-0"} z-10 bg-[var(--surface)]` : ""
      }`}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`flex w-full items-center gap-1 px-3 py-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)] ${
          active ? "text-themed" : "text-themed-dim hover:text-themed"
        } ${align === "left" ? "justify-start" : "justify-end"}`}
      >
        {label}
        <Icon className={`w-3 h-3 shrink-0 ${active ? "opacity-100" : "opacity-40"}`} />
      </button>
    </th>
  );
}
