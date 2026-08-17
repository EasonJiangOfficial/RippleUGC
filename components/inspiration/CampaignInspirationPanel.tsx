"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

import { useEffect, useState } from "react";
import { Target, ChevronDown, AlertCircle } from "lucide-react";
import { InspirationSection } from "@/components/campaigns/InspirationSection";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "./EmptyState";

interface CampaignOption {
  id: string;
  name: string;
}

/**
 * "Tracked competitors" section — pick a campaign, then manage that campaign's
 * inspiration sources via the existing <InspirationSection>.
 */
export function CampaignInspirationPanel() {
  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/campaigns");
        if (!res.ok) throw new Error("Failed to load campaigns");
        const data: Array<{ id: string; name: string }> = await res.json();
        if (cancelled) return;
        const options = data.map((c) => ({ id: c.id, name: c.name }));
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

  return (
    <section className="space-y-5" aria-labelledby="tracked-competitors-heading">
      <SectionHeader
        eyebrow="Your watchlist"
        icon={Target}
        accent="blue"
        title={
          <>
            Tracked <em>competitors</em>
          </>
        }
        description="Follow specific accounts per campaign. Their latest videos surface here while you write scripts."
        meta={
          !loading && !error && campaigns.length > 0 && selectedId ? (
            <div className="relative">
              <label htmlFor="campaign-picker" className="sr-only">
                Choose campaign
              </label>
              <Select value={selectedId || "__empty__"} onValueChange={(v) => setSelectedId(v)}>
                <SelectTrigger className="appearance-none rounded-xl border border-themed surface-secondary py-2 pl-3 pr-9 text-sm font-medium text-themed transition-colors hover:bg-themed-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]" id="campaign-picker">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                {campaigns.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
                              </SelectContent>
              </Select>
              <ChevronDown
                className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-themed-dim"
                aria-hidden
              />
            </div>
          ) : undefined
        }
      />

      {loading ? (
        <div className="h-40 animate-pulse rounded-[14px] surface-secondary" />
      ) : error ? (
        <div className="flex items-center gap-2 rounded-[14px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-4 py-3 text-sm text-[var(--color-danger)]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      ) : campaigns.length === 0 ? (
        <EmptyState
          icon={Target}
          title="No campaigns to track yet"
          description="Create a campaign first, then add competitor accounts to watch their videos for inspiration."
          action={{ label: "Go to Campaigns", href: "/campaigns" }}
        />
      ) : (
        selectedId && (
          <InspirationSection key={selectedId} campaignId={selectedId} />
        )
      )}
    </section>
  );
}
