"use client";

/**
 * Dashboard alert strip (§7) — mounted at the top of the brand + community
 * dashboards, below the page header. Shows the unread count and the top 3
 * unread alerts (WARN first, then most recent) with a ghost "View All" link
 * to the full alerts page. Renders NOTHING when there are no unread alerts,
 * and fails silently (alerts are secondary to the dashboard). Polls every
 * 5 minutes via the shared useUnreadAlerts hook.
 */
import Link from "next/link";
import { Zap } from "lucide-react";
import { timeAgo } from "@/lib/relative-time";
import type { OrgTrendAlertDTO } from "@/lib/alerts/org-trend-feed";
import { useUnreadAlerts, type AlertsVariant } from "./useUnreadAlerts";
import { useDashboardAlertsVisible } from "./useDashboardAlertsVisible";

const SEVERITY_RANK: Record<string, number> = { WARN: 0, INFO: 1, WIN: 2 };

/**
 * Triage window: the strip shows 3 rows but fetches the 20 most-recent unread
 * (the API's newest-first page) so WARN-first ordering ranks the real unread
 * set — with limit=3 the newest WIN/INFO rows would crowd WARNs out of the
 * fetch before triage could see them. 20 matches the API's default page size;
 * a WARN older than the 20 newest unread can still miss, which is acceptable
 * for a dashboard teaser whose "View All" page has the full triage.
 */
const STRIP_FETCH_LIMIT = 20;

/** WARN first, then most recent — the strip's triage ordering. */
export function orderStripAlerts(
  alerts: readonly OrgTrendAlertDTO[],
): OrgTrendAlertDTO[] {
  return [...alerts].sort((a, b) => {
    const sev =
      (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3);
    if (sev !== 0) return sev;
    return b.lastTriggeredAt.localeCompare(a.lastTriggeredAt);
  });
}


function subjectDisplayName(a: OrgTrendAlertDTO): string {
  if (a.subjectKind === "editor") return a.editorName ?? "Unknown editor";
  // ⛔ TOMBSTONE: a `subjectKind: "va"` arm stood here. The whole VaTrendAlert
  // family (VA_WARMUP_BACKLOG / _SLOW / _STRONG / VA_QUEUE_CLEARED) was
  // computed from WarmupTask counts and went with the in-app warmup product —
  // see lib/alerts/org-trend-feed.ts's own tombstone. `OrgTrendAlertDTO` has
  // three arms now, so this branch was unreachable and `a.vaName` did not
  // exist on any of them.
  if (a.subjectKind === "campaign") return a.campaignName ?? "Unknown UGC deal";
  return a.creatorName ?? "Unknown creator";
}

export function AlertNotificationStrip({
  variant,
}: {
  variant: AlertsVariant;
}) {
  // useUnreadAlerts MUST be called before useDashboardAlertsVisible: the
  // component tests assert on the FIRST fetch() call being the unread-alerts
  // request (URL/limit assertions), and effect order follows hook call order.
  const { unreadCount, alerts } = useUnreadAlerts(variant, {
    limit: STRIP_FETCH_LIMIT,
  });
  const dashboardAlertsVisible = useDashboardAlertsVisible(variant);
  // Gate on BOTH: the org's showDashboardAlerts preference AND having unread
  // alerts. `dashboardAlertsVisible === null` means the preference hasn't
  // resolved yet — withhold rendering rather than flash the strip on and
  // then hide it once a pref-false response arrives.
  if (dashboardAlertsVisible !== true || unreadCount <= 0) return null;

  const href = variant === "brand" ? "/brand/alerts" : "/community/alerts";
  const top = orderStripAlerts(alerts).slice(0, 3);

  return (
    // The canonical card surface, not shadcn's `Card` (which adds a `shadow` —
    // depth is structural in V2.1, never a blur).
    <div className="surface-card p-4">
      <div className="flex items-center gap-2.5">
        <Zap className="h-4 w-4 text-[var(--color-primary)]" aria-hidden="true" />
        <span className="text-body-sm font-semibold text-themed">
          Team alerts
        </span>
        <span
          aria-label={`${unreadCount} unread alerts`}
          className="nums inline-flex items-center rounded-sm border border-current px-1.5 font-mono text-micro text-[var(--color-danger)]"
        >
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
        <Link
          href={href}
          className="ml-auto inline-flex h-7 items-center border border-[var(--border-strong)] px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
        >
          View All
        </Link>
      </div>
      {top.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {top.map((a) => (
            <li
              key={a.id}
              className="flex items-baseline gap-2 text-body-sm text-themed-muted"
            >
              {/* 7px SQUARE status dot — the spec's typographic status mark. */}
              <span
                aria-hidden="true"
                className={
                  a.group === "WINS"
                    ? "h-[7px] w-[7px] shrink-0 self-center bg-[var(--color-success)]"
                    : "h-[7px] w-[7px] shrink-0 self-center bg-[var(--color-warning)]"
                }
              />
              <span className="truncate">
                <span className="font-medium text-themed">
                  {subjectDisplayName(a)}
                </span>
                : {a.title}
              </span>
              <span className="nums ml-auto shrink-0 font-mono text-micro text-themed-dim">
                {timeAgo(a.lastTriggeredAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
