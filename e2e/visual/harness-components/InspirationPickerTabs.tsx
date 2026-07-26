"use client";

/**
 * Visual-harness recreation of the tab row + hint line from
 * `InspirationPickerPanel` (`components/posts/InspirationPickerPanel.tsx`),
 * branch `fix/inspiration-picker-tabs` (PR #1091), SHA 6f82dc80 — read
 * READ-ONLY out of `.claude/worktrees/picker-tabs`.
 *
 * Faithful copy of the tab-row + hint markup (source lines ~791-828 at the
 * read SHA above), rewired to take the tab set + active tab as props instead
 * of the panel's internal fetch/pagination state. NOT the live component —
 * re-sync or delete once #1091 merges.
 *
 * Rendered inside the REAL `SlideoutPanel` (already on `main`, imported
 * directly — not copied) so the width/padding context matches production:
 * `width="max-w-xl"`, the same value `InspirationPickerPanel` passes.
 */
import { useState } from "react";
import {
  SlideoutPanel,
  SLIDEOUT_LAYER_BASE,
} from "@/components/ui/SlideoutPanel";
import type { HarnessPickerTab } from "../fixtures/picker-tabs";

export function InspirationPickerTabsHarness({
  tabs,
  hints,
  initialTab,
  title,
}: {
  tabs: ReadonlyArray<{ id: HarnessPickerTab; label: string }>;
  hints: Record<HarnessPickerTab, string>;
  initialTab: HarnessPickerTab;
  title: string;
}) {
  const [tab, setTab] = useState<HarnessPickerTab>(initialTab);

  return (
    <SlideoutPanel
      open
      onClose={() => {}}
      title={title}
      width="max-w-xl"
      layer={SLIDEOUT_LAYER_BASE}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <div
            role="tablist"
            aria-label="Source filter"
            className="inline-flex flex-wrap items-center gap-1 p-1 surface-secondary rounded-lg w-fit max-w-full"
          >
            {tabs.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(t.id)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 ${
                    active
                      ? "bg-[var(--surface)] text-themed shadow-sm"
                      : "text-themed-dim hover:text-themed-muted"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          <p
            className="text-[11px] leading-snug text-themed-dim"
            data-testid="picker-tab-hint"
          >
            {hints[tab]}
          </p>
        </div>
        <div className="rounded-lg border border-dashed border-themed px-3 py-8 text-center text-xs text-themed-dim">
          (Video grid omitted — this harness isolates the tab row + hint.)
        </div>
      </div>
    </SlideoutPanel>
  );
}
