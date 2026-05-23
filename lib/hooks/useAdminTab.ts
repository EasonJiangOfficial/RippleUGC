"use client";

import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  type AdminTab,
  buildAdminTabHref,
  resolveAdminTab,
} from "@/lib/admin/admin-tabs";

/**
 * useAdminTab — URL-as-source-of-truth for the admin dashboard's active tab.
 *
 * - Reads the active tab from `?tab=<slug>` on every render. Invalid or
 *   missing slugs fall back to the default ("stats"). See `resolveAdminTab`
 *   for the allowlist.
 * - `setTab` updates the URL via `router.replace` (NOT push), so flipping
 *   tabs does not spam the browser history with back-button entries.
 * - Back/forward navigation re-runs `useSearchParams`, which re-resolves the
 *   tab — no extra wiring needed.
 *
 * The returned tuple mirrors `useState`: `[activeTab, setActiveTab]`.
 */
export function useAdminTab(): readonly [AdminTab, (next: AdminTab) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Resolve current tab from URL. `useSearchParams` is reactive, so this
  // re-runs whenever the URL changes (including via back/forward).
  const activeTab = useMemo<AdminTab>(
    () => resolveAdminTab(searchParams?.get("tab")),
    [searchParams],
  );

  const setTab = useCallback(
    (next: AdminTab) => {
      // Build current params snapshot. `useSearchParams` returns a read-only
      // proxy; pass its string form to URLSearchParams so we get a mutable copy.
      const current = new URLSearchParams(searchParams?.toString() ?? "");
      const href = buildAdminTabHref(pathname ?? "/admin", current, next);
      // `replace` (not push): we don't want every tab click to add a history
      // entry. The user's back button should take them out of /admin, not
      // through every tab they've inspected.
      router.replace(href, { scroll: false });
    },
    [router, pathname, searchParams],
  );

  return [activeTab, setTab] as const;
}
