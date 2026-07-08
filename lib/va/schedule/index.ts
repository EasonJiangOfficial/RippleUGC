/**
 * lib/va/schedule — PURE VA posting scheduler (§2 of ultra-workflow-v2.md).
 *
 * Two deterministic pieces operating on plain typed inputs (no Prisma, no
 * worker, no React, no I/O — unit-testable in isolation):
 *   - `buildDayGrids`   — per-campaign slot templates anchored to the VA shift.
 *   - `onBrandApproval` — approval-time fill into the next free slot.
 * Plus `capacityGuard` (pre-flight) and the shared constants/types.
 *
 * Later increments wire these to the DB (loadVaDriveScheduleContext) and the
 * dispatch choke point; this module stays side-effect-free.
 */

export { buildDayGrids } from "./build-day-grids";
export { onBrandApproval, NoQualifyingSlotError } from "./on-brand-approval";
export type { OnBrandApprovalInput } from "./on-brand-approval";

export {
  capacityGuard,
  jitter,
  skipBreaks,
  usableWindow,
  zonedWallTimeToUtc,
  localMinToUtc,
  instantToLocal,
  parseDateISO,
  addCalendarDays,
  VA_MIN_GAP,
  SAME_ACCOUNT_GAP,
  WARMUP_PRE,
  WARMUP_POST,
  DEFAULT_INTERVAL,
  PUBLISH_BUFFER_MIN,
  JITTER_MAX_MIN,
} from "./helpers";

export type {
  VaShiftProfile,
  ShiftBreak,
  CampaignSlot,
  CampaignDayGrid,
  CapacityReport,
  UsableWindow,
  CalendarDate,
} from "./helpers";
