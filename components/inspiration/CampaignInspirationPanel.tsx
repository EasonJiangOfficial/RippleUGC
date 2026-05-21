"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Folders, Loader2 } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { InspirationSection } from "@/components/campaigns/InspirationSection";

interface CampaignOption {
  id: string;
  name: string;
}

/**
 * "Your Inspiration Creators" section — pick a campaign, then manage that
 * campaign's inspiration sources via the existing <InspirationSection>.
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
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <Folders className="w-5 h-5 text-blue-400" />
        <h2 className="text-xl font-semibold text-themed">
          Your Inspiration Creators
        </h2>
      </div>
      <p className="text-sm text-themed/60">
        Track competitors per campaign — their recent videos appear here for
        inspiration when you write scripts.
      </p>

      {loading ? (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="w-6 h-6 animate-spin text-themed/40" />
        </div>
      ) : error ? (
        <p className="text-sm text-red-400 py-4">{error}</p>
      ) : campaigns.length === 0 ? (
        <GlassCard className="text-center py-10">
          <Folders className="w-8 h-8 mx-auto mb-2 text-themed/30" />
          <p className="text-sm text-themed/60">
            Create a campaign first to start tracking inspiration creators.
          </p>
          <Link
            href="/campaigns"
            className="inline-block mt-3 text-sm font-medium text-blue-400 hover:text-blue-300"
          >
            Go to Campaigns →
          </Link>
        </GlassCard>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <label
              htmlFor="campaign-picker"
              className="text-sm text-themed/60"
            >
              Campaign
            </label>
            <select
              id="campaign-picker"
              value={selectedId ?? ""}
              onChange={(e) => setSelectedId(e.target.value)}
              className="surface-secondary border border-themed rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-600/50"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          {selectedId && (
            <InspirationSection key={selectedId} campaignId={selectedId} />
          )}
        </>
      )}
    </section>
  );
}
