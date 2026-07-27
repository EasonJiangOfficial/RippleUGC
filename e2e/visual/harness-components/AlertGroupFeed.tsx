"use client";

/**
 * Visual harness for the REAL grouped alert feed —
 * `AlertGroupCard` from `app/admin/components/AdminSystemHealthTab.tsx` is
 * IMPORTED, not copied, so this can never drift from the shipped panel.
 *
 * `AlertGroupCard` is already props-driven for its collapsed state (the whole
 * point of grouping is that the collapsed feed costs no per-row query), so the
 * only transport to stub is the members fetch it fires when a group is
 * EXPANDED. That stub is installed during the render body, before any child
 * effect runs — same mechanism as InlineVideoPlayerStates.
 *
 * Three surfaces are rendered so one screenshot proves the whole fix:
 *   1. the grouped feed (one line per source/code — the Drive incident is ONE
 *      row that says "22 alerts", not 22 rows),
 *   2. the same feed with a group expanded to its member rows,
 *   3. the empty state.
 *
 * The empty-state block is a verbatim copy of the one in
 * AdminSystemHealthTab.tsx (the `groups.length === 0` branch, ~line 1337) —
 * it lives inside the page-level component and takes no props, so it cannot be
 * imported without rendering the whole authenticated, fetch-driven tab.
 */
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import {
  AlertGroupCard,
  type AlertGroup,
} from "@/app/admin/components/AdminSystemHealthTab";

export interface AlertGroupFeedProps {
  readonly groups: readonly AlertGroup[];
  /** Response for the drill-down fetch fired when a group is expanded. */
  readonly members: unknown;
  /** Group key to render pre-expanded, if any. */
  readonly expandedKey?: string;
  readonly stateFilter?: "open" | "resolved" | "all";
}

function installStubFetch(members: unknown): void {
  window.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      json: async () => members,
    }) as unknown as Response) as typeof fetch;
}

export function AlertGroupFeed({
  groups,
  members,
  expandedKey,
  stateFilter = "all",
}: AlertGroupFeedProps) {
  // Runs exactly once, during this parent's first render — before any
  // AlertGroupCard child mounts and fires its members fetch.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(members);
    return null;
  });

  const [openKey, setOpenKey] = useState<string | null>(expandedKey ?? null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <div className="space-y-1.5">
      {groups.map((g) => (
        <AlertGroupCard
          key={g.key}
          group={g}
          stateFilter={stateFilter}
          expanded={openKey === g.key}
          onToggle={() => setOpenKey(openKey === g.key ? null : g.key)}
          expandedId={expandedId}
          onToggleExpand={setExpandedId}
          resolvingId={null}
          onResolve={async () => {}}
        />
      ))}
    </div>
  );
}

/**
 * Verbatim copy of the feed's empty state — see the header note for why this
 * one block is copied rather than imported.
 * Source: app/admin/components/AdminSystemHealthTab.tsx, branch
 * fix/alert-triage-client-crashes.
 */
export function AlertFeedEmptyState({
  stateFilter = "open",
}: {
  stateFilter?: "open" | "resolved" | "all";
}) {
  return (
    <div className="text-center py-12 text-sm text-themed-dim flex flex-col items-center gap-2">
      <ShieldCheck className="h-6 w-6 text-emerald-500" />
      <div>No {stateFilter === "open" ? "open" : ""} alerts.</div>
    </div>
  );
}
