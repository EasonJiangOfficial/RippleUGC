"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Desktop sidebar icon-rail collapse state, persisted to localStorage so the
 * user's choice survives reloads. Defaults to expanded. The stored value is
 * read on mount inside an effect (never during render) so server and first
 * client render agree — avoiding an SSR/hydration mismatch.
 *
 * `"1"` = collapsed (icon rail), any other value / missing = expanded. The
 * creator shell and the org-staff workspace shell pass DIFFERENT storage keys
 * so their rails toggle independently.
 */
export function useSidebarCollapse(storageKey: string): {
  collapsed: boolean;
  toggle: () => void;
} {
  const [collapsed, setCollapsed] = useState(false);

  // Read persisted preference once on mount (effect, not render — hydration).
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (window.localStorage.getItem(storageKey) === "1") {
        setCollapsed(true);
      }
    } catch {
      // localStorage unavailable — keep the expanded default.
    }
  }, [storageKey]);

  // Persist every change.
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(storageKey, collapsed ? "1" : "0");
    } catch {
      // ignore write failures (private mode / quota)
    }
  }, [storageKey, collapsed]);

  const toggle = useCallback(() => setCollapsed((prev) => !prev), []);

  return { collapsed, toggle };
}
