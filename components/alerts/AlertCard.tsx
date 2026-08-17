"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * One creator-trend-alert card (§7). Wins render with an emerald accent,
 * needs-attention with amber; the icon follows the alert type; the metric
 * chip is derived from the stored `context` snapshot. Money-free by
 * construction — the DTO carries no pay data on either lens.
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
              : "/community/creators",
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
  const accent = isWin
    ? "bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] text-[var(--color-success)]"
    : "bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] text-[var(--color-warning)]";

  return (
    <article
      aria-label={`${alert.title}: ${subjectName ?? subject.ariaKind}`}
      className={cn(
        "surface-card p-4 rounded-lg border border-themed hover:bg-[var(--surface-hover)] transition-colors",
        !alert.readAt && "border-l-2",
        !alert.readAt && (isWin ? "border-l-emerald-500" : "border-l-amber-500"),
      )}
    >
      <div className="flex items-start gap-3">
        {/* Type icon, group-tinted */}
        <span
          className={cn(
            "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
            accent,
          )}
        >
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>

        <div className="min-w-0 flex-1">
          {/* Creator identity + timestamp */}
          <div className="flex items-center gap-2">
            {subjectImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={subjectImage}
                alt=""
                className="h-8 w-8 rounded-full object-cover"
              />
            ) : (
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent-fill)]/30 text-xs font-bold text-themed">
                {(subjectName ?? "?")[0]?.toUpperCase()}
              </span>
            )}
            <span className="truncate text-sm font-medium text-themed">
              {subjectName ?? subject.unknownName}
            </span>
            {chip && (
              <span
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold nums",
                  accent,
                )}
              >
                {chip}
              </span>
            )}
            <span className="ml-auto shrink-0 text-xs text-themed-dim">
              {timeAgo(alert.lastTriggeredAt)}
            </span>
          </div>

          <p className="mt-2 text-sm font-bold text-themed">{alert.title}</p>
          <p className="mt-0.5 text-sm text-themed-muted line-clamp-2">
            {alert.message}
          </p>

          {/* Actions */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Link
              href={subjectHref}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-fill)] px-3 py-1.5 text-xs font-medium text-[var(--accent-fill-label)] transition-colors hover:bg-[var(--color-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/20"
            >
              {subjectLabel}
            </Link>
            {!alert.readAt && (
              <button
                type="button"
                aria-label="Mark alert as read"
                onClick={() => onMarkRead(alert.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/20"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Mark Read
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss alert"
              onClick={() => onDismiss(alert.id)}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/20"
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
                className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-[var(--link)] transition-colors hover:bg-[var(--surface-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/20 dark:text-[var(--loud-link)]"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                Ping Discord
              </button>
            )}
          </div>

          {/* Inline channel picker for the manual Discord ping */}
          {canPing && pickerOpen && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Select value={pingChannelId || "__empty__"} onValueChange={(v) => setPingChannelId(v)} disabled={pinging}>
                <SelectTrigger className="glass-input max-w-[220px] rounded-lg px-3 py-1.5 text-xs disabled:opacity-50" aria-label="Discord channel to ping">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                <SelectItem value="__empty__">Choose a channel…</SelectItem>
                {discordChannels.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
                              </SelectContent>
              </Select>
              <button
                type="button"
                onClick={handlePing}
                disabled={!pingChannelId || pinging}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-fill)] px-3 py-1.5 text-xs font-medium text-[var(--accent-fill-label)] transition-colors hover:bg-[var(--accent-fill)] focus:outline-none focus:ring-2 focus:ring-[var(--focus)]/20 disabled:opacity-50"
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
