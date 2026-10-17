/**
 * Swello locks a post 2h before its (jittered) posting time and answers any
 * edit inside that window with 423. `editRemoteSwelloPost` refuses LOCKED
 * itself, per live account, when `latestTime - now <= LOCK_MS`.
 *
 * This is that rule as a pure function, so the planner row draws the change-time
 * control exactly where the server would accept the edit. The value must equal
 * `LOCK_MS` in lib/swello/remote-edit.ts; `lib/swello/__tests__/edit-lock.test.ts`
 * reads that file and fails if they drift.
 */
export const SWELLO_EDIT_LOCK_MS = 2 * 60 * 60_000;

/** Swello statuses a live account may be edited in; must equal `LIVE_REMOTE` in remote-edit.ts (guarded by the same test). */
export const SWELLO_EDITABLE_REMOTE_STATUSES: readonly string[] = ["scheduled", "queued", "assigned"];

/** True when any returned account time is inside Swello's lock (inclusive, as the server compares). */
export function swelloEditLocked(times: ReadonlyArray<string | null | undefined>, now: number = Date.now()): boolean {
  return times.some(time => {
    const at = time ? Date.parse(time) : NaN;
    return Number.isFinite(at) && at - now <= SWELLO_EDIT_LOCK_MS;
  });
}
