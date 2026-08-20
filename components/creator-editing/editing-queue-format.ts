/**
 * Pure formatting for the `/editing` queue. No React, no transport — so the
 * copy the creator reads is testable without a DOM.
 *
 * ⚠️ NO EM DASHES in anything returned from this file. It is all user-facing.
 */
import type { EditingQueueRow } from "@/app/api/creator/editing-queue/route";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * "How long has the editor had this." Rounded DOWN and coarse on purpose: a
 * creator wants "3 days", not "3 days 4 hours 11 minutes", and a number that
 * ticks every minute reads as a countdown when there is no deadline.
 */
export function elapsedLabel(
  since: string | null | undefined,
  now: number = Date.now(),
): string | null {
  if (!since) return null;
  const started = Date.parse(since);
  if (Number.isNaN(started)) return null;
  const ms = now - started;
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) {
    const m = Math.floor(ms / MINUTE);
    return `${m} minute${m === 1 ? "" : "s"} ago`;
  }
  if (ms < DAY) {
    const h = Math.floor(ms / HOUR);
    return `${h} hour${h === 1 ? "" : "s"} ago`;
  }
  const d = Math.floor(ms / DAY);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** The row's headline. Posts have no title column, so the description is it. */
export function rowLabel(row: Pick<EditingQueueRow, "description">): string {
  const text = row.description?.trim();
  if (!text) return "Untitled post";
  return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}

/**
 * The one-line status of a row that is still out at the editor.
 *
 * `editorState` is the editor's own sub-workflow inside the EDITING phase, so
 * "picked it up" and "has not opened it yet" are genuinely different facts and
 * the creator is told which one they are looking at.
 */
export function inFlightStatus(
  row: Pick<EditingQueueRow, "editorState" | "editStartedAt">,
  now: number = Date.now(),
): string {
  if (row.editorState === "IN_PROGRESS") {
    const started = elapsedLabel(row.editStartedAt, now);
    return started ? `Editing started ${started}` : "Editing started";
  }
  return "Waiting for your editor to start";
}
