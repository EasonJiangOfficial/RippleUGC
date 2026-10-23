/**
 * Drive-watch import-folder resolution: which Google Drive folder the poller
 * may read from, why it was paused, and how to name the folder in a log/alert.
 */

/** The three Drive folder ids that decide where auto-import reads from. */
import {
  isVaManagedFulfilmentActive,
  type ManagedFulfilmentUser,
} from "@/lib/va/managed-creator";

export interface DriveImportFolderConfig {
  /** Legacy/main folder id (always present, may be the empty string pre-setup). */
  folderId: string;
  /** RAW inbox id (creator uploads) — the one folder the importer must NEVER read. */
  rawFolderId: string | null;
  /** Edited READY folder id — polled instead of the main folder when set. */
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
 * be the RAW inbox.
 *
 * A config that KNOWS about a RAW inbox (`rawFolderId` set) must never fall
 * back to the bare `folderId` — that legacy `?? folderId` fallback is exactly
 * the hole where `folderId` still points at the RAW inbox and the poller would
 * start importing unedited footage. Require a READY folder distinct from the
 * RAW inbox, or pause.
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
): DriveImportOutcome {
  const { folderId, rawFolderId, readyFolderId } = folder;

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
): string | null {
  const outcome = resolveDriveImport(folder);
  return outcome.kind === "import" ? outcome.folderId : null;
}

/**
 * The skip reason when {@link resolveDriveImportFolderId} returns null, else
 * null. Derived from the SAME decision as the resolver so the two never drift.
 */
export function resolveDriveImportSkipReason(
  folder: DriveImportFolderConfig,
): DriveImportSkipReason | null {
  const outcome = resolveDriveImport(folder);
  return outcome.kind === "skip" ? outcome.reason : null;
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
 * the misconfiguration (no READY folder vs. READY aliases the RAW inbox vs. no
 * folder ever selected) so the operator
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
): string | null {
  const reason = resolveDriveImportSkipReason(folder);
  if (reason === null) return null;
  const label = driveWatchFolderLabel(folder);
  const messagesByReason: Record<DriveImportSkipReason, string> = {
    "ready-aliases-raw": `drive-watch folder "${label}" has a READY folder that ALIASES the RAW inbox — auto-import is paused (fail-closed) so unedited RAW footage is never published. Point readyFolderId at a folder distinct from rawFolderId.`,
    "no-ready-folder": `drive-watch folder "${label}" has no READY folder configured — auto-import is paused (fail-closed) until readyFolderId is set.`,
    "folder-not-selected": `drive-watch folder "${label}" (row ${folder.id}, user ${folder.userId}) has NO Drive folder selected yet — auto-import is paused (fail-closed). Either pick a folder for this campaign in Drive settings, or delete this watch-folder row if Drive was connected by mistake.`,
  };
  return messagesByReason[reason];
}

/**
 * Does a VA hold this Drive folder's footage instead of auto-publishing it?
 *
 * Keyed on roster MEMBERSHIP × CURRENT ENTITLEMENT: staff only hold footage for
 * a creator who is both on the roster and still paying for it.
 *
 * ⚠️ THE DOWNGRADE HAZARD IS THE POINT. When this flips false the worker stops
 * holding footage and starts auto-publishing it — taking a creator OFF the
 * roster, or letting their plan lapse, has exactly the effect a plan downgrade
 * used to.
 *
 * ⚠️ `owner` MUST be loaded with `MANAGED_FULFILMENT_SELECT`. A payload carrying
 * only `managedByVa` fails closed, i.e. it RESUMES auto-publish for a managed
 * creator — the loud direction, but still wrong. Widen the select.
 */
export function isVaManagedDriveOwner(
  owner: ManagedFulfilmentUser | null | undefined,
): boolean {
  return isVaManagedFulfilmentActive(owner);
}
