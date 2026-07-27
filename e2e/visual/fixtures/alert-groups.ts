/**
 * Fixture data for the grouped admin alert panel.
 *
 * These are the REAL unresolved rows from the 2026-07-26 production sweep
 * (`SystemAlert`, read-only query), rolled up the way
 * `GET /api/admin/alerts?group=1` rolls them up — so the screenshot shows what
 * the owner will actually see, not an invented shape.
 *
 * The Google Drive entry is the one that motivated grouping: ONE auth incident
 * opened 22 CRITICAL rows (one per watch folder) and the ungrouped feed read as
 * "22 users need to reconnect Drive".
 */
import type { AlertGroup } from "@/app/admin/components/AdminSystemHealthTab";

/** Frozen "now" the relative timestamps are rendered against. */
export const ALERT_GROUPS_NOW = "2026-07-26T23:28:00.000Z";

function ago(hours: number): string {
  return new Date(Date.parse(ALERT_GROUPS_NOW) - hours * 3_600_000).toISOString();
}

export const ALERT_GROUPS_FIXTURE: AlertGroup[] = [
  {
    // The misread that motivated grouping — 22 rows, one incident.
    key: "worker/drive-watch/DRIVE_AUTH_FAILED",
    source: "worker/drive-watch",
    code: "DRIVE_AUTH_FAILED",
    severity: "CRITICAL",
    alertCount: 22,
    occurrenceCount: 140,
    openCount: 22,
    firstSeenAt: ago(9),
    lastSeenAt: ago(2),
  },
  {
    key: "worker/scrape-creator/SCRAPE_FAILED",
    source: "worker/scrape-creator",
    code: "SCRAPE_FAILED",
    severity: "ERROR",
    alertCount: 1,
    occurrenceCount: 870,
    openCount: 1,
    firstSeenAt: ago(38 * 24),
    lastSeenAt: ago(15.6),
  },
  {
    key: "client/render/CLIENT_RENDER_CRASH",
    source: "client/render",
    code: "CLIENT_RENDER_CRASH",
    severity: "ERROR",
    alertCount: 5,
    occurrenceCount: 16,
    openCount: 5,
    firstSeenAt: ago(19 * 24),
    lastSeenAt: ago(2.2 * 24),
  },
  {
    key: "cron/capacity-check/CAPACITY_NEAR_LIMIT",
    source: "cron/capacity-check",
    code: "CAPACITY_NEAR_LIMIT",
    severity: "ERROR",
    alertCount: 1,
    occurrenceCount: 12,
    openCount: 1,
    firstSeenAt: ago(6 * 24),
    lastSeenAt: ago(16.5),
  },
  {
    key: "cron/scheduled-recovery/SCHEDULED_SHELLS_ABANDONED",
    source: "cron/scheduled-recovery",
    code: "SCHEDULED_SHELLS_ABANDONED",
    severity: "WARN",
    alertCount: 1,
    occurrenceCount: 2439,
    openCount: 1,
    firstSeenAt: ago(51 * 24),
    lastSeenAt: ago(0.4),
  },
  {
    // Nine distinct workers folded into one line — the second-worst offender
    // in the ungrouped feed.
    key: "worker/*/WORKER_STALLED",
    source: "worker/publish-post",
    code: "WORKER_STALLED",
    severity: "WARN",
    alertCount: 9,
    occurrenceCount: 214,
    openCount: 9,
    firstSeenAt: ago(30 * 24),
    lastSeenAt: ago(5 * 24),
  },
  {
    key: "client/runtime/CLIENT_UNHANDLED_ERROR",
    source: "client/runtime",
    code: "CLIENT_UNHANDLED_ERROR",
    severity: "WARN",
    alertCount: 6,
    occurrenceCount: 29,
    openCount: 6,
    firstSeenAt: ago(24 * 24),
    lastSeenAt: ago(7.4),
  },
  {
    // Partially cleaned up: shows the "N open" amber pill (state filter = all).
    key: "client/runtime/CLIENT_UNHANDLED_REJECTION",
    source: "client/runtime",
    code: "CLIENT_UNHANDLED_REJECTION",
    severity: "WARN",
    alertCount: 6,
    occurrenceCount: 12,
    openCount: 2,
    firstSeenAt: ago(20 * 24),
    lastSeenAt: ago(2.3 * 24),
  },
  {
    // Fully resolved → renders dimmed with the green "resolved" pill.
    key: "client/runtime/CLIENT_CHUNK_LOAD_ERROR",
    source: "client/runtime",
    code: "CLIENT_CHUNK_LOAD_ERROR",
    severity: "ERROR",
    alertCount: 2,
    occurrenceCount: 2,
    openCount: 0,
    firstSeenAt: ago(12 * 24),
    lastSeenAt: ago(11.4 * 24),
  },
];

/** Member rows returned when the Drive group is expanded (drill-down view). */
export const ALERT_GROUP_MEMBERS_FIXTURE = {
  rows: [
    {
      id: "m1",
      severity: "CRITICAL",
      source: "worker/drive-watch",
      code: "DRIVE_AUTH_FAILED",
      message:
        "Google Drive watch renewal failed for folder 'UGC Drops · March' — invalid_grant (token revoked).",
      context: { folderId: "1AbC…", reason: "invalid_grant" },
      contextTruncated: false,
      fingerprint: "fp-m1",
      occurrenceCount: 7,
      firstSeenAt: ago(9),
      lastSeenAt: ago(2),
      recentOccurrences: null,
      resolvedAt: null,
      resolvedBy: null,
      reopenCount: 0,
      entityType: "driveFolder",
      entityId: "folder-1",
    },
    {
      id: "m2",
      severity: "CRITICAL",
      source: "worker/drive-watch",
      code: "DRIVE_AUTH_FAILED",
      message:
        "Google Drive watch renewal failed for folder 'Client B — raw' — invalid_grant (token revoked).",
      context: { folderId: "1DeF…", reason: "invalid_grant" },
      contextTruncated: false,
      fingerprint: "fp-m2",
      occurrenceCount: 6,
      firstSeenAt: ago(9),
      lastSeenAt: ago(2.5),
      recentOccurrences: null,
      resolvedAt: null,
      resolvedBy: null,
      reopenCount: 1,
      entityType: "driveFolder",
      entityId: "folder-2",
    },
    {
      id: "m3",
      severity: "CRITICAL",
      source: "worker/drive-watch",
      code: "DRIVE_AUTH_FAILED",
      message:
        "Google Drive watch renewal failed for folder 'Archive 2025' — invalid_grant (token revoked).",
      context: { folderId: "1GhI…", reason: "invalid_grant" },
      contextTruncated: false,
      fingerprint: "fp-m3",
      occurrenceCount: 4,
      firstSeenAt: ago(8),
      lastSeenAt: ago(3),
      recentOccurrences: null,
      resolvedAt: null,
      resolvedBy: null,
      reopenCount: 0,
      entityType: "driveFolder",
      entityId: "folder-3",
    },
  ],
  total: 22,
  limit: 200,
  offset: 0,
};
