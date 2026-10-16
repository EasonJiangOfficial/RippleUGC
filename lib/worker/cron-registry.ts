import type { WorkerRole } from './roles';

/** Finite active fleet roster; each schedule/name pair is checked against actual registrations. */
export const CRON_REGISTRY = {
  "swello-status-sync": { schedule: "*/15 * * * *", role: "housekeeping", maxGapMs: 2700000 },
  // Two-minute cadence plus the ten-minute grace used by fast publish sweeps.
  "swello-intent-recovery": { schedule: "*/2 * * * *", role: "publish", maxGapMs: 720000 },
  // Bounded Drive retries share the fast publish-sweep cadence and grace.
  "swello-drive-pending-retry": { schedule: "*/2 * * * *", role: "publish", maxGapMs: 720000 },
  "swello-account-sync": { schedule: "*/5 * * * *", role: "housekeeping", maxGapMs: 900000 },
  // B4 (2026-10-16): receipts confirm on their own cadence, independent of the creators import.
  "swello-receipt-reconciliation": { schedule: "*/5 * * * *", role: "housekeeping", maxGapMs: 900000 },
  "publish-stuck-recovery": {
    "schedule": "* * * * *",
    "role": "publish",
    "maxGapMs": 660000
  },
  "scheduled-overdue-recovery": {
    "schedule": "* * * * *",
    "role": "publish",
    "maxGapMs": 660000
  },
  "tiktok-cap-retry": {
    "schedule": "*/5 * * * *",
    "role": "publish",
    "maxGapMs": 900000
  },
  "thumbnail-dead-confirmation": {
    "schedule": "0 */6 * * *",
    "role": "housekeeping",
    "maxGapMs": 64800000
  },
  "token-refresh": {
    "schedule": "0 2 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "inspiration-reconciler": {
    "schedule": "0 4 * * *",
    "role": "enrich",
    "maxGapMs": 97200000
  },
  "token-expiry-alerts": {
    "schedule": "0 9 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "trial-end-alerts": {
    "schedule": "30 9 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "roadmap-reminder-emails": {
    "schedule": "0 14 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "daily-discord-digest": {
    "schedule": "0 8 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "discord-member-provision": {
    "schedule": "*/10 * * * *",
    "role": "housekeeping",
    "maxGapMs": 1800000
  },
  "alert-cleanup": {
    "schedule": "30 3 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "stripe-reconciliation": {
    "schedule": "0 5 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "credit-cycle-rollover": {
    "schedule": "0 3 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "boosted-campaign-charges": {
    "schedule": "20 3 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "escrow-reconcile": {
    "schedule": "0 3 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "escrow-deposit-release": {
    "schedule": "15 * * * *",
    "role": "housekeeping",
    "maxGapMs": 10800000
  },
  "escrow-disburse": {
    "schedule": "*/5 * * * *",
    "role": "housekeeping",
    "maxGapMs": 900000
  },
  "escrow-wise-reconcile": {
    "schedule": "*/30 * * * *",
    "role": "housekeeping",
    "maxGapMs": 5400000
  },
  "referral-withdrawal-reconcile": {
    "schedule": "35 * * * *",
    "role": "housekeeping",
    "maxGapMs": 10800000
  },
  "stripe-connect-payouts": {
    "schedule": "20 * * * *",
    "role": "housekeeping",
    "maxGapMs": 10800000
  },
  "wise-batch-payouts": {
    "schedule": "25 * * * *",
    "role": "housekeeping",
    "maxGapMs": 10800000
  },
  "auto-pay-cycles": {
    "schedule": "15 5 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "maturity-settlement-sweep": {
    "schedule": "20 5 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "payday-view-refresh": {
    "schedule": "0 7 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "sapient-poll-sweep": {
    "schedule": "*/10 * * * *",
    "role": "housekeeping",
    "maxGapMs": 1800000
  },
  "edit-deadline-sweep": {
    "schedule": "*/10 * * * *",
    "role": "housekeeping",
    "maxGapMs": 1800000
  },
  "clip-retention-sweep": {
    "schedule": "0 * * * *",
    "role": "housekeeping",
    "maxGapMs": 10800000
  },
  "creator-trend-alerts": {
    "schedule": "30 5 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "editor-trend-alerts": {
    "schedule": "45 5 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "campaign-pace-alerts": {
    "schedule": "31 6 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "creator-performance-emails": {
    "schedule": "15 6 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "post-milestone-emails": {
    "schedule": "45 6 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "editor-job-notify": {
    "schedule": "*/5 * * * *",
    "role": "housekeeping",
    "maxGapMs": 900000
  },
  "health-alert-digest": {
    "schedule": "*/10 * * * *",
    "role": "housekeeping",
    "maxGapMs": 1800000
  },
  "runtime-capacity-scheduler": {
    "schedule": "*/5 * * * *",
    "role": "housekeeping",
    "maxGapMs": 900000
  },
  "runtime-capacity-inspiration": {
    "schedule": "*/5 * * * *",
    "role": "enrich",
    "maxGapMs": 900000
  },
  "capacity-check": {
    "schedule": "0 7 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "groq-model-check": {
    "schedule": "20 7 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "heartbeat-monitor-scheduler": {
    "schedule": "*/15 * * * *",
    "role": "housekeeping",
    "maxGapMs": 2700000
  },
  "heartbeat-monitor-inspiration": {
    "schedule": "*/15 * * * *",
    "role": "enrich",
    "maxGapMs": 2700000
  },
  "alert-health-probe": {
    "schedule": "*/30 * * * *",
    "role": "housekeeping",
    "maxGapMs": 5400000
  },
  "alert-rollup": {
    "schedule": "*/5 * * * *",
    "role": "housekeeping",
    "maxGapMs": 900000
  },
  "anomaly-check": {
    "schedule": "*/10 * * * *",
    "role": "housekeeping",
    "maxGapMs": 1800000
  },
  "inspiration-rotation": {
    "schedule": "0 * * * *",
    "role": "enrich",
    "maxGapMs": 10800000
  },
  "auto-refresh-views": {
    "schedule": "0 * * * *",
    "role": "enrich",
    // Observation tolerance, not a hard execution timeout: 4h nominal loop
    // budget +15m lease slack +1h recovery tick +45m margin. The legacy
    // last-completed heartbeat still alerts independently after 30h.
    "maxGapMs": 21600000
  },
  "partner-analytics-refresh": {
    "schedule": "0 */6 * * *",
    "role": "enrich",
    "maxGapMs": 64800000
  },
  "boosted-youtube-refresh": {
    "schedule": "*/15 * * * *",
    "role": "enrich",
    "maxGapMs": 7500000
  },
  "boosted-instagram-refresh": {
    "schedule": "*/15 * * * *",
    "role": "enrich",
    "maxGapMs": 7500000
  },
  "boosted-tiktok-refresh": {
    "schedule": "*/15 * * * *",
    "role": "enrich",
    "maxGapMs": 7500000
  },
  "boosted-facebook-refresh": {
    "schedule": "*/15 * * * *",
    "role": "enrich",
    "maxGapMs": 2700000
  },
  "popular-creator-metric-refresh": {
    "schedule": "0 6 * * *",
    "role": "enrich",
    "maxGapMs": 97200000
  },
  "drive-token-refresh": {
    "schedule": "*/45 * * * *",
    "role": "housekeeping",
    "maxGapMs": 8100000
  },
  "editor-pool-stale-sweep": {
    "schedule": "*/5 * * * *",
    "role": "housekeeping",
    "maxGapMs": 900000
  },
  "edit-request-timeout-sweep": {
    "schedule": "*/5 * * * *",
    "role": "housekeeping",
    "maxGapMs": 900000
  },
  "discord-health": {
    "schedule": "15 */6 * * *",
    "role": "housekeeping",
    "maxGapMs": 64800000
  },
  "discord-trending-drops": {
    "schedule": "0 15 * * *",
    "role": "housekeeping",
    "maxGapMs": 97200000
  },
  "discord-trend-drop-resume": {
    "schedule": "*/5 * * * *",
    "role": "housekeeping",
    "maxGapMs": 900000
  },
  "inspiration-ask-orphan-sweep": {
    "schedule": "*/10 * * * *",
    "role": "enrich",
    "maxGapMs": 1800000
  }
} as const satisfies Record<string, {schedule:string;role:WorkerRole;maxGapMs:number}>;
export type CronJobName = keyof typeof CRON_REGISTRY;
