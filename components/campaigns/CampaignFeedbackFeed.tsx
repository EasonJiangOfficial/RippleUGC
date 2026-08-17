"use client";

/**
 * CampaignFeedbackFeed — the CREATOR-FACING campaign-wide brand feedback feed
 * (client).
 *
 * Lists the most recent rejection feedback the brand left across the WHOLE
 * campaign (every member's submissions, not just the viewer's), so any
 * creator on the campaign can learn from peer feedback: video card
 * (thumbnail when available, caption snippet, platforms), the brand's
 * reason, the creator's display name, and when it was decided.
 *
 * Additive: rendered ALONGSIDE the existing campaign view, never replacing
 * it. The post owner's own experience (decision email + the Brand feedback
 * card on their post page) is unchanged.
 *
 * Self-gates: renders nothing while loading and nothing when the API refuses
 * (non-member, non-brand campaign). An empty-but-allowed feed shows a short
 * empty state so creators know feedback will appear here.
 *
 * MONEY-FREE + EMAIL-FREE by shape: the API payload
 * (lib/campaigns/feedback/types) carries no earnings and no email; this view
 * renders none. It imports ONLY the pure-type module — never a server barrel.
 */
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { format, parseISO } from "date-fns";
import { MessageSquareQuote, Video as VideoIcon } from "lucide-react";
import type {
  CampaignFeedbackItem,
  CampaignFeedbackResponse,
} from "@/lib/campaigns/feedback/types";

function safeDate(iso: string): string | null {
  try {
    return format(parseISO(iso), "MMM d, yyyy");
  } catch {
    return null;
  }
}

/** Prettify a platform enum value (TIKTOK → TikTok). */
function platformLabel(platform: string): string {
  const map: Record<string, string> = {
    TIKTOK: "TikTok",
    INSTAGRAM: "Instagram",
    YOUTUBE: "YouTube",
    FACEBOOK: "Facebook",
  };
  return map[platform.toUpperCase()] ?? platform;
}

function FeedbackCard({ item }: { item: CampaignFeedbackItem }) {
  const decided = safeDate(item.decidedAt);
  return (
    <div
      data-testid="campaign-feedback-card"
      className="rounded-xl border border-themed surface-secondary p-4 flex gap-4"
    >
      <div className="w-16 shrink-0">
        <div className="aspect-[9/16] rounded-lg overflow-hidden bg-black/10 dark:bg-white/5 relative">
          {item.thumbnailUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={item.thumbnailUrl}
              alt={item.caption || "Submission"}
              className="absolute inset-0 w-full h-full object-cover"
            />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center">
              <VideoIcon className="w-5 h-5 text-themed-dim" />
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-semibold text-themed truncate">
            {item.creatorName ?? "Creator"}
          </span>
          {item.platforms.map((p) => (
            <span
              key={p}
              className="rounded-full surface-card border border-themed px-2 py-0.5 text-[10px] font-medium text-themed-muted"
            >
              {platformLabel(p)}
            </span>
          ))}
          {decided && (
            <span className="text-[11px] text-themed-dim ml-auto shrink-0">
              {decided}
            </span>
          )}
        </div>

        {item.caption && (
          <p className="text-xs text-themed-dim mt-1 truncate">{item.caption}</p>
        )}

        <div className="mt-2 rounded-lg border-l-2 border-[color-mix(in_srgb,var(--color-warning)_60%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_7%,transparent)] px-3 py-2">
          <p className="text-sm text-themed leading-relaxed whitespace-pre-wrap break-words">
            {item.reason}
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * Campaign-wide brand feedback section. Returns null while loading or when
 * the API refuses (non-member / not a brand campaign); shows an empty state
 * when the campaign simply has no feedback yet.
 */
export function CampaignFeedbackFeed({ campaignId }: { campaignId: string }) {
  const [data, setData] = useState<CampaignFeedbackResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!campaignId) return;
    let cancelled = false;
    setLoading(true);

    fetch(`/api/campaigns/${campaignId}/feedback`)
      .then((res) =>
        res.ok ? (res.json() as Promise<CampaignFeedbackResponse>) : null,
      )
      .then((payload) => {
        if (!cancelled) setData(payload);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  if (loading) return null;
  if (!data) return null;

  // Community / own Ultra campaigns are reviewed by the Ripple team (the VA),
  // not a brand — the API returns isBrandSponsored=false for those. Absent
  // (older cached payload) → default to the brand heading.
  const brandSponsored = data.isBrandSponsored !== false;
  const feedbackLabel = brandSponsored ? "Brand feedback" : "Ripple team feedback";
  const emptyLabel = brandSponsored
    ? "No brand feedback yet. When the brand leaves feedback on a submission, it shows up here for the whole campaign."
    : "No feedback yet. When the Ripple team leaves feedback on a submission, it shows up here for the whole campaign.";

  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
      className="chart-card overflow-hidden"
      data-testid="campaign-feedback-feed"
    >
      <div className="px-5 py-4 border-b border-themed flex items-center gap-3">
        <span
          aria-hidden
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
        >
          <MessageSquareQuote className="w-[18px] h-[18px]" />
        </span>
        <div className="flex-1 min-w-0">
          <h3 className="text-[15px] font-semibold tracking-tight text-themed">
            {feedbackLabel}
          </h3>
          <p className="text-xs text-themed-dim mt-0.5">
            Recent feedback across this campaign, shared so everyone can learn
            from it
          </p>
        </div>
      </div>

      {data.items.length === 0 ? (
        <p
          data-testid="campaign-feedback-empty"
          className="px-5 py-6 text-sm text-themed-dim"
        >
          {emptyLabel}
        </p>
      ) : (
        <div className="p-4 space-y-3">
          {data.items.map((item) => (
            <FeedbackCard key={item.postId} item={item} />
          ))}
        </div>
      )}
    </motion.div>
  );
}
