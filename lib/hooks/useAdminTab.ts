"use client";

import { useCallback, useEffect, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  type AdminTab,
  buildAdminTabHref,
  isAdminTab,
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
 * - If the URL contains an invalid `?tab=` value (typo or stale link), we
 *   canonicalize it to a clean URL so the address bar matches the rendered
 *   tab. This avoids confusing "I'm on Stats but the URL says manag" states.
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

  // Canonicalize bad URLs: if `?tab=` is present but not in the allowlist,
  // strip it so the address bar matches the rendered tab. `isAdminTab` ALSO
  // rejects null/undefined; we explicitly check for the param's presence so
  // we don't kick off a router.replace on every clean /admin load.
  const rawTab = searchParams?.get("tab") ?? null;
  useEffect(() => {
    if (rawTab !== null && !isAdminTab(rawTab)) {
      const current = new URLSearchParams(searchParams?.toString() ?? "");
      current.delete("tab");
      const cleanQuery = current.toString();
      const cleanHref =
        cleanQuery.length > 0
          ? `${pathname ?? "/admin"}?${cleanQuery}`
          : (pathname ?? "/admin");
      router.replace(cleanHref, { scroll: false });
    }
  }, [rawTab, router, pathname, searchParams]);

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
