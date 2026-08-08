"use client";

/**
 * One creator-trend-alert card (§7). Wins carry the `ok` status colour,
 * needs-attention the `warn` one; the icon follows the alert type; the metric
 * chip is derived from the stored `context` snapshot. Money-free by
 * construction — the DTO carries no pay data on either lens.
 *
 * V2.2 typography: every control in the action row is SENTENCE CASE at
 * `text-control` (12px). It used to mix an all-caps "MARK READ / DISMISS /
 * PING DISCORD" against a sentence-case "View Creator →" — siblings in one row
 * disagreeing with each other. Caps are reserved for the quiet, NON-interactive
 * labels on this card (the status tag, the timestamp readout). Controls sit one
 * step below the `body-sm` title and message they act on.
 *
 * V2.1 (Signal · Grid · Klein): the card is the canonical `surface-card` — it
 * used to re-declare `rounded-lg border border-themed` on top of that class,
 * which already supplies both. Status is typographic (a square-edged tag with
 * a current-colour hairline, never a filled pill), the subject plate is the
 * shared `ui/Avatar`, and Klein is spent only on the one link out — a grid of
 * filled Klein buttons, one per row, would stop the accent meaning anything.
 */
import { useState } from "react";
import Link from "next/link";
import {
  Activity,
  Check,
  CheckCircle2,
  Clock,
  DollarSign,
  Send,
  TrendingDown,
  TrendingUp,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/ui/Avatar";
import { timeAgo } from "@/lib/relative-time";
import type { CreatorTrendAlertType } from "@/lib/alerts/creator-trends/types";
import { alertChipText as creatorAlertChipText } from "@/lib/alerts/creator-trends/chip";
import type { EditorTrendAlertType } from "@/lib/alerts/editor-trends/types";
import { alertChipText as editorAlertChipText } from "@/lib/alerts/editor-trends/chip";
import type { VaTrendAlertType } from "@/lib/alerts/va-trends/types";
import { alertChipText as vaAlertChipText } from "@/lib/alerts/va-trends/chip";
import type { CampaignTrendAlertType } from "@/lib/alerts/campaign-trends/types";
import { alertChipText as campaignAlertChipText } from "@/lib/alerts/campaign-trends/chip";
import type { OrgTrendAlertDTO } from "@/lib/alerts/org-trend-feed";
import type { AvailableChannel } from "@/lib/approval/messaging-types";
import type { AlertsVariant } from "./useUnreadAlerts";

// Re-exported so existing importers (and tests) keep resolving it from here
// while the money-free implementation lives in the shared chip module.
export { creatorAlertChipText as alertChipText };

const CREATOR_TYPE_ICON: Record<CreatorTrendAlertType, LucideIcon> = {
  MOMENTUM_DECLINE: TrendingDown,
  AVG_VIEWS_DECLINE: TrendingDown,
  MOMENTUM_SURGE: TrendingUp,
  ENGAGEMENT_DECLINE: Activity,
  ENGAGEMENT_SURGE: Zap,
  CADENCE_COLLAPSE: Activity,
  GOING_DORMANT: Clock,
  BREAKOUT_POST: Zap,
  VIRAL_VELOCITY: TrendingUp,
  CONSISTENCY_MILESTONE: CheckCircle2,
};

const EDITOR_TYPE_ICON: Record<EditorTrendAlertType, LucideIcon> = {
  EDITOR_QUEUE_BACKLOG: Clock,
  EDITOR_THROUGHPUT_SLOW: TrendingDown,
  EDITOR_THROUGHPUT_STRONG: TrendingUp,
  EDITOR_QUEUE_CLEARED: CheckCircle2,
};

const VA_TYPE_ICON: Record<VaTrendAlertType, LucideIcon> = {
  VA_WARMUP_BACKLOG: Clock,
  VA_WARMUP_SLOW: TrendingDown,
  VA_WARMUP_STRONG: TrendingUp,
  VA_QUEUE_CLEARED: CheckCircle2,
};

const CAMPAIGN_TYPE_ICON: Record<CampaignTrendAlertType, LucideIcon> = {
  UNDER_DELIVERY: TrendingDown,
  BUDGET_CAP_80: DollarSign,
  BUDGET_CAP_100: DollarSign,
};

export interface AlertCardProps {
  alert: OrgTrendAlertDTO;
  variant: AlertsVariant;
  onMarkRead: (id: string) => void;
  onDismiss: (id: string) => void;
  /** True when the org has a Discord connection (shows the Ping button). */
  discordConnected?: boolean;
  /** The connected guild's channels, for the ping picker. */
  discordChannels?: readonly AvailableChannel[];
  /** Post this alert to a chosen channel. Resolves on success/failure alike. */
  onPing?: (id: string, channelId: string) => Promise<void>;
}

export function AlertCard({
  alert,
  variant,
  onMarkRead,
  onDismiss,
  discordConnected = false,
  discordChannels = [],
  onPing,
}: AlertCardProps) {
  const isWin = alert.group === "WINS";

  // Per-subjectKind derived display fields. A switch (rather than nested
  // ternaries) keeps this readable now that there are 4 subject kinds.
  const subject = (() => {
    switch (alert.subjectKind) {
      case "editor":
        return {
          icon: EDITOR_TYPE_ICON[alert.alertType] ?? Zap,
          chip: editorAlertChipText(alert),
          name: alert.editorName,
          image: alert.editorImage,
          href:
            variant === "brand"
              ? `/brand/team/editors/${alert.editorId}`
              : `/community/team/editors/${alert.editorId}`,
          label: "View Editor →",
          unknownName: "Unknown editor",
          ariaKind: "editor",
        };
      case "va":
        return {
          icon: VA_TYPE_ICON[alert.alertType] ?? Zap,
          chip: vaAlertChipText(alert),
          name: alert.vaName,
          image: alert.vaImage,
          href:
            variant === "brand"
              ? `/brand/team/va/${alert.vaId}`
              : `/community/team/va/${alert.vaId}`,
          label: "View VA →",
          unknownName: "Unknown VA",
          ariaKind: "VA",
        };
      case "campaign":
        // Org dashboards have no dedicated per-campaign detail page — the
        // closest real surface is the owning creator's page.
        return {
          icon: CAMPAIGN_TYPE_ICON[alert.alertType] ?? Zap,
          chip: campaignAlertChipText(alert),
          name: alert.campaignName,
          image: alert.campaignImage,
          href:
            variant === "brand"
              ? `/brand/creators/${alert.creatorId}`
              : `/community/creators/${alert.creatorId}`,
          label: "View Creator →",
          unknownName: "Unknown campaign",
          ariaKind: "campaign",
        };
      default:
        return {
          icon: CREATOR_TYPE_ICON[alert.alertType] ?? Zap,
          chip: creatorAlertChipText(alert),
          name: alert.creatorName,
          image: alert.creatorImage,
          href:
            variant === "brand"
              ? `/brand/creators/${alert.creatorId}`
              : `/community/creators/${alert.creatorId}`,
          label: "View Creator →",
          unknownName: "Unknown creator",
          ariaKind: "creator",
        };
    }
  })();

  const Icon = subject.icon;
  const chip = subject.chip;
  const subjectName = subject.name;
  const subjectImage = subject.image;

  // Manual "Ping Discord" (Phase-1 fallback): pick a channel, post the alert.
  const canPing =
    alert.subjectKind === "creator" &&
    discordConnected &&
    typeof onPing === "function";
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pingChannelId, setPingChannelId] = useState("");
  const [pinging, setPinging] = useState(false);

  const handlePing = async () => {
    if (!onPing || !pingChannelId) return;
    setPinging(true);
    try {
      await onPing(alert.id, pingChannelId);
      setPickerOpen(false);
      setPingChannelId("");
    } finally {
      setPinging(false);
    }
  };
  const subjectHref = subject.href;
  const subjectLabel = subject.label;
  // Full class literals (never interpolated) so Tailwind's scanner sees them.
  // Day: ok #077453 5.30:1 / warn #8A5A00 5.43:1 on the ground; Night: ok
  // #3FCFA4 10.12:1 / warn #E2C14B 11.34:1 — all above the 4.5:1 body floor.
  const toneText = isWin
    ? "text-[var(--color-success)]"
    : "text-[var(--color-warning)]";
  const toneEdge = isWin
    ? "border-l-[var(--color-success)]"
    : "border-l-[var(--color-warning)]";

  return (
    <article
      aria-label={`${alert.title}: ${subjectName ?? subject.ariaKind}`}
      className={cn(
        // `surface-card` already carries the raised fill, the hairline and
        // radius 0 — the card no longer re-declares any of it.
        "surface-card p-4 transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]",
        !alert.readAt && "border-l-2",
        !alert.readAt && toneEdge,
      )}
    >
      <div className="flex items-start gap-3">
        {/* Type icon on a square current-colour plate — no fill, no pill. */}
        <span
          className={cn(
            "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center border border-current",
            toneText,
          )}
        >
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>

        <div className="min-w-0 flex-1">
          {/* Creator identity + timestamp */}
          <div className="flex items-center gap-2">
            <Avatar name={subjectName} src={subjectImage} size={32} />
            <span className="truncate text-body-sm font-medium text-themed">
              {subjectName ?? subject.unknownName}
            </span>
            {chip && (
              // Tag variant: 1px current-colour border, 2px radius,
              // transparent fill, mono figures (visual spec § Status).
              <span
                className={cn(
                  "nums inline-flex shrink-0 items-center rounded-sm border border-current px-2 py-0.5 font-mono text-micro",
                  toneText,
                )}
              >
                {chip}
              </span>
            )}
            <span className="ml-auto shrink-0 font-mono text-micro text-themed-dim">
              {timeAgo(alert.lastTriggeredAt)}
            </span>
          </div>

          <p className="mt-2 text-body-sm font-semibold text-themed">
            {alert.title}
          </p>
          <p className="mt-0.5 line-clamp-2 text-body-sm text-themed-muted">
            {alert.message}
          </p>

          {/* Actions. The way out is a Klein LINK, not a Klein fill: this card
              repeats once per row, and a filled primary per row would spend the
              accent everywhere ("one primary per view"). */}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Link
              href={subjectHref}
              className="inline-flex items-center gap-1.5 text-control text-[var(--link)] transition-colors duration-state ease-state hover:underline"
            >
              {subjectLabel}
            </Link>
            {!alert.readAt && (
              <button
                type="button"
                aria-label="Mark alert as read"
                onClick={() => onMarkRead(alert.id)}
                className="inline-flex h-7 items-center gap-1.5 border border-[var(--border-strong)] px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Mark Read
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss alert"
              onClick={() => onDismiss(alert.id)}
              className="inline-flex h-7 items-center gap-1.5 px-2.5 text-control text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Dismiss
            </button>

            {canPing && (
              <button
                type="button"
                aria-label="Ping this alert to Discord"
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen((v) => !v)}
                className="inline-flex h-7 items-center gap-1.5 border border-[var(--border-strong)] px-2.5 text-control text-[var(--link)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                Ping Discord
              </button>
            )}
          </div>

          {/* Inline channel picker for the manual Discord ping */}
          {canPing && pickerOpen && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select
                aria-label="Discord channel to ping"
                value={pingChannelId}
                disabled={pinging}
                onChange={(e) => setPingChannelId(e.target.value)}
                className="glass-input max-w-[220px] px-3 py-1.5 text-body-sm disabled:opacity-50"
              >
                <option value="">Choose a channel…</option>
                {discordChannels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={handlePing}
                disabled={!pingChannelId || pinging}
                // Hover strengthens the border rather than lightening the
                // fill — mirrors ui/EmptyState's CTA. There is no
                // `--accent-fill-hover`, and Night's `--color-primary-hover`
                // (#96ABFF) under a white label would fail contrast. The hover
                // edge is `--loud-link`: the fill is theme-stable Klein, so the
                // edge that has to show up on it must be too (it was a raw
                // `#7C96FF` here until that token existed).
                className="inline-flex h-9 items-center gap-1.5 border border-[var(--accent-fill-border)] bg-[var(--accent-fill)] px-4 text-body-sm font-medium text-[var(--accent-fill-label)] transition-colors duration-state ease-state hover:border-[var(--loud-link)] active:translate-y-px disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                {pinging ? "Sending…" : "Send"}
              </button>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
