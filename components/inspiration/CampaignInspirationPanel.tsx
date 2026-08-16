"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Target, ChevronDown, AlertCircle } from "lucide-react";
import { InspirationSection } from "@/components/campaigns/InspirationSection";
import {
  inspirationCampaignOptions,
  type InspirationCampaignOption,
  type InspirationCampaignSelectorRow,
} from "@/lib/inspiration/campaign-selector";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "@/components/ui/EmptyState";

/**
 * "Tracked competitors" section — pick a campaign, then manage that campaign's
 * inspiration sources via the existing <InspirationSection>.
 */
export function CampaignInspirationPanel() {
  const [campaigns, setCampaigns] = useState<InspirationCampaignOption[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /**
   * <InspirationSection> is remounted on every campaign change (key={selectedId})
   * so it cannot show the previous campaign's sources while the new fetch is in
   * flight. Now that the picker lives INSIDE that block, the remount also
   * destroys the <select> the user is operating: a keyboard user pressing ↓
   * fires change, the node is replaced, and focus falls to <body> mid-selection.
   * Re-focus the freshly-mounted node so keyboard selection keeps working.
   */
  const refocusPicker = useRef(false);
  const pickerRef = useCallback((el: HTMLSelectElement | null) => {
    if (el && refocusPicker.current) {
      refocusPicker.current = false;
      el.focus();
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Same data-layer filter as the campaigns page: COMMUNITY-org rows
        // (the "UGC Program") stay on Communities nav, not this picker.
        const res = await fetch("/api/campaigns?excludeCommunities=1");
        if (!res.ok) throw new Error("Failed to load campaigns");
        const data: InspirationCampaignSelectorRow[] = await res.json();
        if (cancelled) return;
        const options = inspirationCampaignOptions(data);
        setCampaigns(options);
        if (options.length > 0) setSelectedId(options[0].id);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * The campaign picker. Owner, 2026-08: "campaign selector should be built
   * into the block" — it used to be the SectionHeader's `meta`, floating to
   * the right of "Tracked competitors" and outside the card it controls, so it
   * now rides into <InspirationSection> as its headerAccessory instead.
   * Label stays sr-only: the strip holds exactly one control, and the owner's
   * whole ask in this pass was to take small labels OFF this page.
   */
  const campaignPicker =
    !loading && !error && campaigns.length > 0 && selectedId ? (
      <div className="relative">
        <label htmlFor="campaign-picker" className="sr-only">
          Choose campaign
        </label>
        <select
          id="campaign-picker"
          ref={pickerRef}
          value={selectedId}
          onChange={(e) => {
            refocusPicker.current = true;
            setSelectedId(e.target.value);
          }}
          className="appearance-none rounded-xl border border-themed surface-secondary py-2 pl-3 pr-9 text-sm font-medium text-themed transition-colors hover:bg-themed-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
        >
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-themed-dim"
          aria-hidden
        />
      </div>
    ) : undefined;

  return (
    <section className="space-y-5" aria-labelledby="tracked-competitors-heading">
      {/* Owner, 2026-08 ("remove your watchlist"): no eyebrow. Description kept. */}
      <SectionHeader
        icon={Target}
        accent="blue"
        title={
          <>
            Tracked <em>competitors</em>
          </>
        }
        description="Follow specific accounts per campaign. Their latest videos surface here while you write scripts."
      />

      {loading ? (
        <div className="h-40 animate-pulse rounded-[14px] surface-secondary" />
      ) : error ? (
        <div className="flex items-center gap-2 rounded-[14px] border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-4 py-3 text-sm text-[var(--color-danger)]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      ) : campaigns.length === 0 ? (
        <EmptyState
          icon={Target}
          title="No campaigns yet"
          description="Create a campaign first, then add competitor accounts to watch their videos for inspiration."
          action={{ label: "Create campaign", href: "/campaigns/new" }}
        />
      ) : (
        selectedId && (
          <InspirationSection
            key={selectedId}
            campaignId={selectedId}
            headerAccessory={campaignPicker}
          />
        )
      )}
    </section>
  );
}
