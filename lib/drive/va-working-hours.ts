/**
 * VA working-hours defaults for ULTRA drive scheduling.
 *
 * VaAssignment will eventually carry vaTimezone + vaWorkingHours; until that
 * ships, every ULTRA creator gets the same Mon–Fri 09:00–17:00 Pacific window.
 */

export interface VaWorkingHours {
  /** ISO weekday: 1 = Monday … 7 = Sunday */
  days: number[];
  /** Wall-clock start in the VA timezone, "HH:MM" */
  start: string;
  /** Wall-clock end in the VA timezone, "HH:MM" */
  end: string;
}

export interface ResolvedVaSchedule {
  timezone: string;
  workingHours: VaWorkingHours;
}

export const DEFAULT_VA_TIMEZONE = "America/Los_Angeles";

export const DEFAULT_VA_WORKING_HOURS: VaWorkingHours = {
  days: [1, 2, 3, 4, 5],
  start: "09:00",
  end: "17:00",
};

/** Shape we will read from VaAssignment once timezone columns land. */
export interface VaAssignmentScheduleFields {
  vaTimezone?: string | null;
  vaWorkingHours?: unknown;
}

function isValidTime(t: unknown): t is string {
  return typeof t === "string" && /^\d{2}:\d{2}$/.test(t);
}

function parseVaWorkingHours(raw: unknown): VaWorkingHours | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.days)) return null;
  const days = o.days.filter(
    (d): d is number => typeof d === "number" && d >= 1 && d <= 7,
  );
  if (days.length === 0) return null;
  if (!isValidTime(o.start) || !isValidTime(o.end)) return null;
  return { days: [...new Set(days)].sort(), start: o.start, end: o.end };
}

/**
 * Resolve the VA timezone + working window for a creator.
 * Falls back to Mon–Fri 09:00–17:00 America/Los_Angeles when assignment
 * fields are missing or malformed.
 */
export function resolveVaWorkingHours(
  assignment?: VaAssignmentScheduleFields | null,
): ResolvedVaSchedule {
  const timezone =
    typeof assignment?.vaTimezone === "string" && assignment.vaTimezone.length > 0
      ? assignment.vaTimezone
      : DEFAULT_VA_TIMEZONE;
  const workingHours =
    parseVaWorkingHours(assignment?.vaWorkingHours) ?? DEFAULT_VA_WORKING_HOURS;
  return { timezone, workingHours };
}

/**
 * Google Drive folder to poll for auto-import.
 *
 * ULTRA watches the READY folder ONLY — and FAILS CLOSED (Inc 8): an Ultra
 * folder with no `readyFolderId` returns null, meaning "skip this folder +
 * alert admin". The previous `?? folderId` fallback silently imported from the
 * legacy single folder, which on a managed campaign holds unedited footage —
 * the one folder the importer must never touch.
 *
 * Every OTHER plan may opt into the same split: set a READY folder and only it
 * is polled, leaving the main folder as a staging area. Leave it unset (the
 * default) and the main folder is polled, exactly as before.
 */
export function resolveDriveImportFolderId(
  folder: {
    folderId: string;
    readyFolderId: string | null;
  },
  isUltra: boolean,
): string | null {
  if (isUltra) return folder.readyFolderId;
  return folder.readyFolderId ?? folder.folderId;
}

export function isUltraCreator(plan: string): boolean {
  return plan === "ULTRA";
}
