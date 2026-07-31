/**
 * VA working-hours defaults for managed-creator drive scheduling.
 *
 * VaAssignment will eventually carry vaTimezone + vaWorkingHours; until that
 * ships, every managed creator gets the same Mon–Fri 09:00–17:00 Pacific window.
 */
import {
  isVaManagedFulfilmentActive,
  type ManagedFulfilmentUser,
} from "@/lib/va/managed-creator";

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

/** The three Drive folder ids that decide where auto-import reads from. */
export interface DriveImportFolderConfig {
  /** Legacy/main folder id (always present, may be the empty string pre-setup). */
  folderId: string;
  /** RAW inbox id (creator uploads) — the one folder the importer must NEVER read. */
  rawFolderId: string | null;
  /** VA-edited READY folder id — the only folder a MANAGED creator is polled from. */
  readyFolderId: string | null;
}

/**
 * Why auto-import was paused (fail-closed) for a folder. Lets the worker alert
 * name the exact misconfiguration an operator must fix.
 *
 * `folder-not-selected` (added for the 2026-07-11 alert-storm incident):
 * distinct from `no-ready-folder`. `no-ready-folder` means the two-folder
 * READY column is simply `null` — a config that never opted into the
 * two-folder flow. `folder-not-selected` means the EFFECTIVE import folder id
 * (whichever of readyFolderId/folderId would have been used) resolved to a
 * non-null but BLANK/whitespace-only string — the OAuth-stub shape
 * (`folderId: ""`, see app/api/oauth/google-drive/callback/route.ts) that got
 * flipped `isActive: true` without a folder ever being picked. Before this
 * fix, that shape fell through to `{ kind: "import", folderId: "" }` here
 * while the worker's own falsy check (`if (!importFolderId)`) treated `""` as
 * unsafe — the two decisions disagreed, so the worker paused but
 * {@link resolveDriveImportSkipReason} returned `null` ("importable"),
 * producing a blank, reason-less alert message every poll.
 */
export type DriveImportSkipReason =
  | "no-ready-folder"
  | "ready-aliases-raw"
  | "ready-aliases-main"
  | "folder-not-selected";

type DriveImportOutcome =
  | { kind: "import"; folderId: string }
  | { kind: "skip"; reason: DriveImportSkipReason };

/** A Drive folder id column is "not really set" when null OR blank/whitespace. */
function isBlankFolderId(id: string): boolean {
  return id.trim().length === 0;
}

/**
 * The ONE invariant, decided in one place: never import from a folder KNOWN to
 * be the RAW inbox, regardless of plan.
 *
 * ULTRA imports ONLY from a dedicated READY folder distinct from BOTH the
 * main folder and the RAW inbox; anything else pauses (fail-closed).
 *
 * NON-ULTRA: a config that KNOWS about a RAW inbox (`rawFolderId` set) must
 * never fall back to the bare `folderId`. That legacy `?? folderId` fallback is
 * exactly the post-downgrade hole (Path 2): an ULTRA creator whose plan is
 * flipped to a normal tier by a routine admin action, while `folderId` still
 * points at the RAW inbox, would otherwise start importing unedited footage.
 * Require a READY folder distinct from the RAW inbox, or pause.
 *
 * An ordinary user with NO RAW inbox concept (`rawFolderId` null) is unchanged:
 * a configured READY folder wins, else the main folder is polled — exactly as
 * before, so single-folder users are never broken.
 *
 * Whichever folder id ends up chosen as the import target, a blank/whitespace
 * value is ALWAYS treated as "not selected" (`folder-not-selected`) rather
 * than silently imported — this is what keeps this resolver and
 * {@link resolveDriveImportSkipReason} in agreement (see the reason's doc).
 */
function resolveDriveImport(
  folder: DriveImportFolderConfig,
  isUltra: boolean,
): DriveImportOutcome {
  const { folderId, rawFolderId, readyFolderId } = folder;

  if (isUltra) {
    if (readyFolderId === null) return { kind: "skip", reason: "no-ready-folder" };
    if (isBlankFolderId(readyFolderId)) {
      return { kind: "skip", reason: "folder-not-selected" };
    }
    if (readyFolderId === folderId) {
      return { kind: "skip", reason: "ready-aliases-main" };
    }
    if (rawFolderId !== null && readyFolderId === rawFolderId) {
      return { kind: "skip", reason: "ready-aliases-raw" };
    }
    return { kind: "import", folderId: readyFolderId };
  }

  if (rawFolderId !== null) {
    if (readyFolderId === null) return { kind: "skip", reason: "no-ready-folder" };
    if (isBlankFolderId(readyFolderId)) {
      return { kind: "skip", reason: "folder-not-selected" };
    }
    if (readyFolderId === rawFolderId) {
      return { kind: "skip", reason: "ready-aliases-raw" };
    }
    return { kind: "import", folderId: readyFolderId };
  }

  const effectiveFolderId = readyFolderId ?? folderId;
  if (isBlankFolderId(effectiveFolderId)) {
    return { kind: "skip", reason: "folder-not-selected" };
  }
  return { kind: "import", folderId: effectiveFolderId };
}

/**
 * Google Drive folder to poll for auto-import — or `null` to skip this folder
 * entirely (fail-closed). See {@link resolveDriveImport} for the decision table.
 */
export function resolveDriveImportFolderId(
  folder: DriveImportFolderConfig,
  isUltra: boolean,
): string | null {
  const outcome = resolveDriveImport(folder, isUltra);
  return outcome.kind === "import" ? outcome.folderId : null;
}

/**
 * The skip reason when {@link resolveDriveImportFolderId} returns null, else
 * null. Derived from the SAME decision as the resolver so the two never drift.
 */
export function resolveDriveImportSkipReason(
  folder: DriveImportFolderConfig,
  isUltra: boolean,
): DriveImportSkipReason | null {
  const outcome = resolveDriveImport(folder, isUltra);
  return outcome.kind === "skip" ? outcome.reason : null;
}

/**
 * The RAW folder id to metadata-only-poll for a footage-ready signal — or `null`
 * to skip this folder's RAW poll entirely.
 *
 * The RAW poll is ULTRA-ONLY (the owner's Ultra creators film → upload to their
 * Drive RAW inbox; the poll surfaces that to editors). It is DELIBERATELY
 * independent of the READY-import decision: even when READY import is paused
 * (no readyFolderId configured), footage arriving in RAW must still ping editors.
 * The ONE thing it will never do is confuse RAW with the READY or main folder —
 * so it returns null when `rawFolderId` is null/blank OR aliases either of those
 * (a mis-set config where all three point at one folder would otherwise re-signal
 * on the very files the importer downloads). NEVER downloads/imports — this is a
 * pure guard; the caller lists metadata only.
 */
export function resolveRawPollFolderId(
  folder: DriveImportFolderConfig,
  isUltra: boolean,
): string | null {
  if (!isUltra) return null;
  const { folderId, rawFolderId, readyFolderId } = folder;
  if (rawFolderId === null || isBlankFolderId(rawFolderId)) return null;
  // Never poll a RAW id that is actually the main folder or the READY export
  // folder — those are the importer's territory, not a raw-footage inbox.
  if (rawFolderId === folderId) return null;
  if (readyFolderId !== null && rawFolderId === readyFolderId) return null;
  return rawFolderId;
}

/**
 * Human display label for a watch folder in logs/alerts. `folderName` is the
 * empty string on rows created at OAuth before a folder is picked, which
 * rendered as `[drive-watch] []`; fall back to the folderId so an operator can
 * still identify the folder. On the OAuth-stub shape `folderId` is ALSO the
 * empty string (`folderId: ""` — see the OAuth callback route), which would
 * still render as `[drive-watch] []` with no way to identify the row; fall
 * back one more step to the row id, which is never blank.
 */
export function driveWatchFolderLabel(folder: {
  folderName: string | null;
  folderId: string;
  id: string;
}): string {
  const name = folder.folderName;
  if (name !== null && name.trim().length > 0) return name;
  const folderId = folder.folderId;
  if (folderId.trim().length > 0) return folderId;
  return `row ${folder.id}`;
}

/**
 * Operator-facing fail-closed alert message when auto-import is paused for a
 * folder, or `null` when the folder is importable. The message DISTINGUISHES
 * the misconfiguration (no READY folder vs. READY aliases the RAW inbox vs.
 * READY aliases the main folder vs. no folder ever selected) so the operator
 * knows what to fix, and always identifies the folder by name-or-id (never a
 * blank `[]`).
 *
 * `folder-not-selected` additionally names the watch-folder ROW id and the
 * OWNING USER id — `driveWatchFolderLabel` degrades to the row id for this
 * exact shape (folderName AND folderId both blank), so without the ids
 * spelled out here an operator would have no way to find which user/campaign
 * needs attention (the 2026-07-11 incident: the message was entirely blank).
 */
export function driveImportSkipAlertMessage(
  folder: DriveImportFolderConfig & {
    folderName: string | null;
    id: string;
    userId: string;
  },
  isUltra: boolean,
): string | null {
  const reason = resolveDriveImportSkipReason(folder, isUltra);
  if (reason === null) return null;
  const label = driveWatchFolderLabel(folder);
  const plan = isUltra ? "Managed " : "";
  const messagesByReason: Record<DriveImportSkipReason, string> = {
    "ready-aliases-raw": `${plan}drive-watch folder "${label}" has a READY folder that ALIASES the RAW inbox — auto-import is paused (fail-closed) so unedited RAW footage is never published. Point readyFolderId at a folder distinct from rawFolderId.`,
    "ready-aliases-main": `${plan}drive-watch folder "${label}" has a READY folder equal to the main folder — auto-import is paused (fail-closed). Point readyFolderId at a dedicated READY folder.`,
    "no-ready-folder": `${plan}drive-watch folder "${label}" has no READY folder configured — auto-import is paused (fail-closed) until readyFolderId is set.`,
    "folder-not-selected": `${plan}drive-watch folder "${label}" (row ${folder.id}, user ${folder.userId}) has NO Drive folder selected yet — auto-import is paused (fail-closed). Either pick a folder for this campaign in Drive settings, or delete this watch-folder row if Drive was connected by mistake.`,
  };
  return messagesByReason[reason];
}

/**
 * Is this Drive-watch folder's owner staff-fulfilled?
 *
 * Was `isUltraCreator(plan: string)` — `plan === "ULTRA"` — until spec Q17
 * deleted the tier. It gates the VA READY-import path in the worker: a managed
 * creator's RAW footage is imported into an editor's hands and HELD, while an
 * unmanaged creator's Drive files flow straight to auto-publish. Re-keyed to
 * roster MEMBERSHIP, which is what "a VA is handling this creator's footage"
 * actually means (see lib/va/managed-creator.ts).
 *
 * Re-keyed again to roster MEMBERSHIP × CURRENT ENTITLEMENT: staff only hold
 * footage for a creator who is both on the roster and still paying for it, which
 * restores the self-revocation the `plan === "ULTRA"` test used to provide.
 *
 * ⚠️ The downgrade hazard this predicate carries is UNCHANGED and is the reason
 * it exists at all: when it flips false the worker stops holding footage and
 * starts auto-publishing it (see lib/drive/demote-ultra-folders.ts and
 * lib/drive/__tests__/downgrade-autopublish-blocker.test.ts). Taking a creator
 * OFF the roster — or letting their plan lapse — now has exactly the effect a
 * plan downgrade used to.
 *
 * ⚠️ `owner` MUST be loaded with `MANAGED_FULFILMENT_SELECT` (worker/index.ts
 * already widens the folder's `user` select). A payload carrying only
 * `managedByVa` fails closed, i.e. it resumes AUTO-PUBLISH for a managed
 * creator — the loud direction, but still wrong. Widen the select.
 */
export function isVaManagedDriveOwner(
  owner: ManagedFulfilmentUser | null | undefined,
): boolean {
  return isVaManagedFulfilmentActive(owner);
}
