"use client";

/**
 * Visual harness for the REAL
 * `app/admin/components/costs/AdminCostsPerUserSection.tsx` — imported, not
 * copied, so this can never drift from the shipped component.
 *
 * The component is admin-auth-gated and drives itself off
 * `GET /api/admin/costs/per-user`, which is unreachable locally (see
 * `e2e/visual/README.md`). So this wrapper installs a deterministic stub
 * `fetch` that answers from fixtures — and, crucially, filters/orders/totals
 * those fixtures with the REAL `filterCostRows`/`sortCostRows`/`collectOrgNames`
 * off the REAL query params. A screenshot of "grouped by brand" is therefore a
 * screenshot of the shipped logic, not of a hand-arranged array.
 *
 * The stub is installed DURING RENDER (not in an effect) because React runs a
 * parent's render body before any child's effect — which is exactly when
 * AdminCostsPerUserSection fires its first fetch.
 */
import { useState } from "react";
import AdminCostsPerUserSection from "@/app/admin/components/costs/AdminCostsPerUserSection";
import {
  sortCostRows,
  filterCostRows,
  collectOrgNames,
  isSortKey,
  isSortDir,
  DEFAULT_SORT_KEY,
  DEFAULT_SORT_DIR,
} from "@/lib/admin/costs-per-user-sort";
import { COSTS_PER_USER_FIXTURE_ROWS } from "@/e2e/visual/fixtures/admin-costs-per-user";

const LIMIT = 20;

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const raw = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    const url = new URL(raw, window.location.origin);
    const sortParam = url.searchParams.get("sort");
    const dirParam = url.searchParams.get("dir");
    const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);

    const selected = filterCostRows(COSTS_PER_USER_FIXTURE_ROWS, {
      community: url.searchParams.get("community"),
      brand: url.searchParams.get("brand"),
    });
    const sorted = sortCostRows(
      selected,
      isSortKey(sortParam) ? sortParam : DEFAULT_SORT_KEY,
      isSortDir(dirParam) ? dirParam : DEFAULT_SORT_DIR,
    );

    const body = {
      month: url.searchParams.get("month") ?? "2026-08",
      coverageStartsAt: "2026-07-17",
      rows: sorted.slice((page - 1) * LIMIT, page * LIMIT),
      page,
      limit: LIMIT,
      totalUsers: sorted.length,
      unallocatedCents: 0,
      byCategory: { usageCents: 7274, storageCents: 1220, pfmCents: 5000 },
      totalsCents: 13494,
      tierAverages: {},
      orgs: collectOrgNames(COSTS_PER_USER_FIXTURE_ROWS),
      selectionCostCents: selected.reduce((sum, r) => sum + r.estCostCents, 0),
      selectionMrrCents: selected.reduce((sum, r) => sum + r.currentMrrCents, 0),
    };
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  }) as typeof fetch;
}

export function AdminCostsPerUserHarness() {
  // useState's initializer runs exactly once, during this parent's first
  // render — before the child mounts and fetches.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return <AdminCostsPerUserSection />;
}
