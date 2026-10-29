"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Target, AlertCircle } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { InspirationSection } from "@/components/campaigns/InspirationSection";
import { DEAL_SELECT_CONTENT_CLASS } from "@/components/dashboard/RangeControls";
import {
  inspirationBrandDealOptions,
  inspirationCampaignOptions,
  type InspirationBrandDealRow,
  type InspirationCampaignOption,
  type InspirationCampaignSelectorRow,
} from "@/lib/inspiration/campaign-selector";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "@/components/ui/EmptyState";

/** The creator's UGC deals for the inspiration pickers, fetched once. */
export interface InspirationDealList {
  /** The viewer's own deals (GET /api/campaigns: follows View-as). */
  options: InspirationCampaignOption[];
  /**
   * Every other live brand deal on Ripple (GET /api/inspiration/deals), for
   * the page filter only. Empty unless `includeBrandDeals`.
   */
  all: InspirationCampaignOption[];
  loading: boolean;
  error: string | null;
}

/**
 * Load the deal list the Inspiration page's pickers share: the page-level deal
 * filter and this panel's own picker read ONE fetch (the page calls this and
 * hands the result down). `enabled: false` makes no request, which is how the
 * panel skips its own fetch when the page already supplied the list.
 * `includeBrandDeals` also loads the live brand deals (owner, 2026-10-29:
 * *"it should show all ugc deals on ripple not just the ones the user is
 * in"*). The page turns it off under View-as, where the filter is hidden.
 */
export function useInspirationDeals(
  enabled = true,
  includeBrandDeals = false,
): InspirationDealList {
  const [options, setOptions] = useState<InspirationCampaignOption[]>([]);
  const [all, setAll] = useState<InspirationCampaignOption[]>([]);
  // True until the first answer lands, also while `enabled` is still false
  // (the page enables it once the plan has loaded).
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      try {
        // Same data-layer filter as the campaigns page: COMMUNITY-org rows
        // (the "UGC Program") stay on Communities nav, not this picker.
        const res = await fetch("/api/campaigns?excludeCommunities=1");
        if (!res.ok) throw new Error("Failed to load UGC deals");
        const data: InspirationCampaignSelectorRow[] = await res.json();
        if (cancelled) return;
        setOptions(inspirationCampaignOptions(data));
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
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !includeBrandDeals) return;
    let cancelled = false;
    // Optional: a failure leaves the filter on the viewer's own deals.
    fetch("/api/inspiration/deals")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { deals?: InspirationBrandDealRow[] } | null) => {
        if (!cancelled) setAll(inspirationBrandDealOptions(data?.deals));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled, includeBrandDeals]);

  return { options, all, loading, error };
}

interface CampaignInspirationPanelProps {
  /** The page's deal list. Omitted: the panel fetches its own. */
  deals?: InspirationDealList;
  /**
   * The page's deal filter. Flows ONE way: when the page picks a deal the
   * panel follows it; a pick inside the panel stays local, and clearing the
   * page filter keeps the panel where it is.
   */
  dealId?: string | null;
}

/**
 * "Tracked competitors" section — pick a campaign, then manage that campaign's
 * inspiration sources via the existing <InspirationSection>.
 */
export function CampaignInspirationPanel({
  deals,
  dealId = null,
}: CampaignInspirationPanelProps = {}) {
  const own = useInspirationDeals(deals === undefined);
  const { options: ownDeals, all, loading, error } = deals ?? own;
  // The page may pick a live brand deal the viewer is not in. The panel shows
  // it (read-only: the GET says so) while the page holds it; its own picker
  // and its default otherwise stay on the viewer's deals, so a creator with
  // none still sees "Create UGC deal".
  const pageDeal =
    dealId && !ownDeals.some((c) => c.id === dealId)
      ? all.find((c) => c.id === dealId)
      : undefined;
  const campaigns = pageDeal ? [...ownDeals, pageDeal] : ownDeals;
  const [localId, setLocalId] = useState<string | null>(dealId);
  // Follow the page's deal during render ("adjust state when a prop
  // changes"), so the block never paints one frame on the old deal.
  const [followedDealId, setFollowedDealId] = useState<string | null>(dealId);
  if (followedDealId !== dealId) {
    setFollowedDealId(dealId);
    if (dealId) setLocalId(dealId);
  }
  // Default to the first deal until the user (or the page) picks one.
  const selectedId =
    localId && campaigns.some((c) => c.id === localId)
      ? localId
      : (campaigns[0]?.id ?? null);
  const setSelectedId = setLocalId;

  /**
   * <InspirationSection> is remounted on every campaign change (key={selectedId})
   * so it cannot show the previous campaign's sources while the new fetch is in
   * flight. Now that the picker lives INSIDE that block, the remount also
   * destroys the trigger the user is operating: a keyboard pick closes the
   * popup, the node is replaced, and focus falls to <body> mid-selection.
   * Re-focus the freshly-mounted node so keyboard selection keeps working.
   */
  const refocusPicker = useRef(false);
  const pickerRef = useCallback((el: HTMLButtonElement | null) => {
    if (el && refocusPicker.current) {
      refocusPicker.current = false;
      el.focus();
    }
  }, []);

  /**
   * The campaign picker. Owner, 2026-08: "campaign selector should be built
   * into the block" — it used to be the SectionHeader's `meta`, floating to
   * the right of "Tracked competitors" and outside the card it controls, so it
   * now rides into <InspirationSection> as its headerAccessory instead.
   * Label stays sr-only: the strip holds exactly one control, and the owner's
   * whole ask in this pass was to take small labels OFF this page.
   *
   * The app's standard dropdown (components/shadcn/select.tsx), like the page's
   * deal filter above it, never a native <select> (owner, 2026-10-29: *"it
   * should look like the other ones across the ui for dropdown"*).
   */
  const campaignPicker =
    !loading && !error && campaigns.length > 0 && selectedId ? (
      <div className="min-w-0 max-w-full">
        <label htmlFor="campaign-picker" className="sr-only">
          Choose UGC deal
        </label>
        <Select
          value={selectedId}
          onValueChange={(next) => {
            refocusPicker.current = true;
            setSelectedId(next);
          }}
        >
          <SelectTrigger
            id="campaign-picker"
            ref={pickerRef}
            title={campaigns.find((c) => c.id === selectedId)?.name}
            className="w-auto min-w-0 max-w-[18rem] gap-1.5 [&>span]:!block [&>span]:min-w-0 [&>span]:truncate"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={DEAL_SELECT_CONTENT_CLASS}>
            {campaigns.map((c) => (
              <SelectItem key={c.id} value={c.id} title={c.name}>
                <span className="block truncate">{c.name}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    ) : undefined;

  return (
    <section
      className="space-y-5"
      aria-labelledby="tracked-competitors-heading"
    >
      {/* Owner, 2026-08 ("remove your watchlist"): no eyebrow.
          ⛔ AND NO `description` since 2026-08-31 — screenshotted, captioned
          *"same with this"*. The heading carries it. What sits under it is
          always filled: a skeleton, the error strip, an <EmptyState> naming
          the missing UGC deal, or <InspirationSection>. Do not put one back. */}
      <SectionHeader
        icon={Target}
        accent="blue"
        title={
          <>
            Tracked <em>competitors</em>
          </>
        }
      />

      {loading ? (
        <div className="h-40 animate-pulse rounded-xl surface-secondary" />
      ) : error ? (
        <div className="flex items-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-4 py-3 text-sm text-[var(--color-danger)]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      ) : campaigns.length === 0 ? (
        <EmptyState
          icon={Target}
          title="No UGC deals yet"
          description="Create a UGC deal first, then add competitor accounts to watch their videos for inspiration."
          action={{ label: "Create UGC deal", href: "/campaigns/new" }}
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
