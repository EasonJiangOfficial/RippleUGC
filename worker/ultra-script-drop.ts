/**
 * Daily Ultra script-drop cron.
 *
 * For each ULTRA creator campaign with dailyVideos > 0, creates real planner
 * rows stamped with ultraScriptDroppedAt (script + reference video from brand
 * inspiration). Idempotent via the provenance marker + day-keyed email outbox.
 *
 * Registered in worker/index.ts (07:00 UTC — before the creator opens the planner).
 */
export { runUltraScriptDrop, utcDayKey, utcTodayString } from "@/lib/ultra/script-drop";
export type { UltraScriptDropSummary } from "@/lib/ultra/script-drop";
