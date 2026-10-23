"use client";

/**
 * Dashboard-blocks visibility hook (2026-07-17) — reads the combined
 * (org + creator self-hide) visibility for the Roadmap tab and the combined
 * To-dos + Weekly-goals tabs via GET /api/creator/dashboard-block-visibility.
 * See lib/creator/dashboard-block-visibility.ts for the resolution rules.
 *
 * Fetched ONCE per mount (same convention as useDashboardAlertsVisible — no
 * polling; a fresh page load already picks up a changed setting).
 *
 * Fails OPEN for `roadmap` while loading and on any fetch error — a network
 * hiccup must never silently hide a block that should be visible.
 *
 * ⛳ `todos` FAILS CLOSED, and only `todos`. Owner, 2026-08-31: the to-dos /
 * weekly-goals panel is *"hidden by default"* and appears only once the
 * creator is in an org, so the common answer for this field is `false`.
 * Defaulting it to `true` would mount the panel for every solo creator for one
 * frame and then take it away again, which is the visible flash this hook's
 * gating exists to prevent. See lib/creator/dashboard-block-visibility.ts.
 */
import { useCallback, useEffect, useState } from "react";
import type { DashboardBlockVisibility } from "@/lib/creator/dashboard-block-visibility-shared";

const DEFAULT_VISIBLE: DashboardBlockVisibility = { roadmap: true, todos: false };

export function useDashboardBlockVisibility() {
  const [visibility, setVisibility] = useState<DashboardBlockVisibility>(DEFAULT_VISIBLE);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/creator/dashboard-block-visibility");
      if (res.ok) {
        // Only trust an EXPLICIT boolean — any other shape (missing field,
        // or a same-named key from an unrelated payload in a test mock) falls
        // back to that field's DEFAULT above (`roadmap` open, `todos` shut),
        // never coerces a truthy non-boolean into an answer.
        const raw: unknown = await res.json();
        const roadmap =
          typeof (raw as Record<string, unknown>)?.roadmap === "boolean"
            ? (raw as { roadmap: boolean }).roadmap
            : true;
        const todos =
          typeof (raw as Record<string, unknown>)?.todos === "boolean"
            ? (raw as { todos: boolean }).todos
            : false;
        setVisibility({ roadmap, todos });
      } else {
        setVisibility(DEFAULT_VISIBLE);
      }
    } catch {
      setVisibility(DEFAULT_VISIBLE);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { visibility, loading, reload };
}
