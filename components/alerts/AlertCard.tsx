"use client";

/**
 * One creator-trend-alert card (§7). Wins render with an emerald accent,
 * needs-attention with amber; the icon follows the alert type; the metric
 * chip is derived from the stored `context` snapshot. Money-free by
 * construction — the DTO carries no pay data on either lens.
 */
import Link from "next/link";
import {
  Activity,
  Check,
  CheckCircle2,
  Clock,
  TrendingDown,
  TrendingUp,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { timeAgo } from "@/lib/relative-time";
import type {
  CreatorTrendAlertDTO,
  CreatorTrendAlertType,
} from "@/lib/alerts/creator-trends/types";
import type { AlertsVariant } from "./useUnreadAlerts";

const TYPE_ICON: Record<CreatorTrendAlertType, LucideIcon> = {
  MOMENTUM_DECLINE: TrendingDown,
  AVG_VIEWS_DECLINE: TrendingDown,
  MOMENTUM_SURGE: TrendingUp,
  ENGAGEMENT_DECLINE: Activity,
  ENGAGEMENT_SURGE: Zap,
  CADENCE_COLLAPSE: Activity,
  GOING_DORMANT: Clock,
  BREAKOUT_POST: Zap,
  CONSISTENCY_MILESTONE: CheckCircle2,
};

/** Metric-delta chip text per type, from the context snapshot. */
export function alertChipText(alert: CreatorTrendAlertDTO): string | null {
  const ctx = alert.context ?? {};
  const num = (k: string): number | null =>
    typeof ctx[k] === "number" ? (ctx[k] as number) : null;
  const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;

  switch (alert.alertType) {
    case "MOMENTUM_SURGE":
    case "MOMENTUM_DECLINE": {
      const d = num("deltaPct");
      return d === null ? null : `${signed(d)}% views`;
    }
    case "AVG_VIEWS_DECLINE": {
      const d = num("deltaPct");
      return d === null ? null : `${signed(d)}% avg views`;
    }
    case "ENGAGEMENT_SURGE":
    case "ENGAGEMENT_DECLINE": {
      const d = num("deltaPct");
      return d === null ? null : `${signed(d)}% engagement`;
    }
    case "CADENCE_COLLAPSE": {
      const prior = num("priorPosts");
      const recent = num("recentPosts");
      return prior === null || recent === null
        ? null
        : `${prior} → ${recent} posts/wk`;
    }
    case "GOING_DORMANT": {
      const d = num("daysSinceLast");
      return d === null ? null : `${d}d quiet`;
    }
    case "BREAKOUT_POST": {
      const m = num("multiplier");
      return m === null ? null : `${m}x avg`;
    }
    case "CONSISTENCY_MILESTONE": {
      const s = num("streakDays");
      return s === null ? null : `${s}-day streak`;
    }
  }
}

export interface AlertCardProps {
  alert: CreatorTrendAlertDTO;
  variant: AlertsVariant;
  onMarkRead: (id: string) => void;
  onDismiss: (id: string) => void;
}

export function AlertCard({
  alert,
  variant,
  onMarkRead,
  onDismiss,
}: AlertCardProps) {
  const isWin = alert.group === "WINS";
  const Icon = TYPE_ICON[alert.alertType] ?? Zap;
  const chip = alertChipText(alert);
  const creatorHref =
    variant === "brand"
      ? `/brand/creators/${alert.creatorId}`
      : "/community/creators";
  const accent = isWin
    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-300"
    : "bg-amber-500/10 border-amber-500/30 text-amber-600 dark:text-amber-300";

  return (
    <article
      aria-label={`${alert.title} — ${alert.creatorName ?? "creator"}`}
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
            {alert.creatorImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={alert.creatorImage}
                alt=""
                className="h-8 w-8 rounded-full object-cover"
              />
            ) : (
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-blue-500/40 to-cyan-500/40 text-xs font-bold text-themed">
                {(alert.creatorName ?? "?")[0]?.toUpperCase()}
              </span>
            )}
            <span className="truncate text-sm font-medium text-themed">
              {alert.creatorName ?? "Unknown creator"}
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
              href={creatorHref}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            >
              View Creator →
            </Link>
            {!alert.readAt && (
              <button
                type="button"
                aria-label="Mark alert as read"
                onClick={() => onMarkRead(alert.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Mark Read
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss alert"
              onClick={() => onDismiss(alert.id)}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Dismiss
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}
