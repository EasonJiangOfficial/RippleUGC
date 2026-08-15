/**
 * lib/sheets/handoff-config.ts — CONFIG FOR THE STAFF HANDOFF SHEET (spec Q9).
 *
 * Q9: "One shared internal sheet, staff-only." ONE spreadsheet holds every
 * PRO/MAX scheduled post; customers never see it. Q9 is also explicit that the
 * sheet id must be CONFIGURATION, not a hard-coded literal — "one shared sheet
 * today does not justify baking the id into code" — so the owner-provided id
 * lives in the environment and this module is the only reader of it.
 *
 * ═══ NOTHING HERE IS PRESENT IN THE REPO TODAY, AND THAT IS EXPECTED ════════
 * Spec Q4 records the state of the world: Google Sheets access is entirely NEW.
 * There is no `googleapis` SDK (every Google call in this repo is a hand-rolled
 * `fetch`), no `spreadsheets` OAuth scope consented anywhere, and no service
 * account. So in EVERY environment as it stands — local, preview, production —
 * `getHandoffSheetConfig()` returns `configured: false`, and the handoff path
 * refuses LOUDLY rather than pretending to have written a row.
 *
 * ═══ THE ENV CONTRACT ══════════════════════════════════════════════════════
 * `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are the SAME pair every Drive
 * token refresh already uses (`lib/drive/access-token.ts`) — deliberately
 * reused rather than introducing a parallel OAuth client, because a second
 * client is a second thing to rotate and a second way for a deployment to be
 * half-configured.
 *
 * `HANDOFF_SHEET_REFRESH_TOKEN` is a STAFF refresh token carrying the
 * `https://www.googleapis.com/auth/spreadsheets` scope. It is a platform
 * credential held in the environment in plaintext, exactly like
 * `PLATFORM_WISE_API_TOKEN` — it is NOT a per-user OAuth grant and must never
 * be read from `ConnectedAccount`/`DriveWatchFolder`. Adding the spreadsheets
 * scope to a USER's Drive grant is specifically the thing spec Q4 warns
 * against: it invalidates the sufficiency of every existing Drive grant, and no
 * column records which scopes a grant holds.
 *
 * PRISMA/FETCH-ONLY: imported transitively by `lib/scheduling/enqueue.ts`,
 * which the Railway worker imports. No `next/*`, no `next-auth`, no `react`.
 * `lib/scheduling/__tests__/import-boundary.test.ts` walks this file.
 */

/** Env var names, in the fixed order a missing-config error reports them. */
export const HANDOFF_SHEET_ENV_VARS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "HANDOFF_SHEET_REFRESH_TOKEN",
  "HANDOFF_SHEET_ID",
] as const;

/**
 * Which tab the rows are appended to. Optional — one shared sheet with one
 * fulfilment tab is the Q9 shape, so a sensible default beats forcing every
 * deployment to set a fourth variable.
 *
 * ⚠️ UNVERIFIED against the live sheet as of 2026-08-14 — this is copied from
 * `HANDOFF_SHEET_TAB` in the `ripple-v2` worktree's `.env.local`, not read from
 * Google. The owner's sheet link carries `gid=523328449`, and confirming that
 * gid's tab TITLE requires a live `spreadsheets.get` call, which requires
 * `HANDOFF_SHEET_REFRESH_TOKEN` — not set in any environment this change was
 * made in. If the real tab is not literally named "Scheduled", every append
 * targets the wrong tab and fails NOT_FOUND (loudly — see client.ts's
 * `SheetsFailureKind`), never silently. Confirm the title before relying on
 * this default; set `HANDOFF_SHEET_TAB` explicitly if it differs.
 */
export const DEFAULT_HANDOFF_SHEET_TAB = "Scheduled";

export interface HandoffSheetConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  spreadsheetId: string;
  tab: string;
}

export type HandoffSheetConfigLookup =
  | { readonly configured: true; readonly value: HandoffSheetConfig }
  | { readonly configured: false; readonly missing: readonly string[] };

/**
 * Absent, empty, and whitespace-only are all "not configured" — the same
 * absent/blank test `missingOAuthEnvVars` applies to the Drive pair. A
 * whitespace-only secret is the shape a half-finished deployment actually
 * produces, and treating it as present is how `client_id=undefined` reached
 * Google once already (see `lib/drive/access-token.ts`).
 */
function readTrimmed(name: string): string | null {
  const raw = process.env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Names (in fixed order) of handoff-sheet env vars missing or blank right now. */
export function missingHandoffSheetEnvVars(): string[] {
  return HANDOFF_SHEET_ENV_VARS.filter((name) => readTrimmed(name) === null);
}

/**
 * Resolve the handoff-sheet configuration, or report exactly what is missing.
 *
 * Never throws and never guesses. The caller decides what a missing config
 * means; for the handoff path it means REFUSE (see
 * `lib/sheets/handoff-writer.ts`), never "publish it normally instead" — a
 * PRO/MAX post falling back to auto-publish because a variable was unset is the
 * silent-auto-publish failure the whole unit exists to prevent.
 */
export function getHandoffSheetConfig(): HandoffSheetConfigLookup {
  const missing = missingHandoffSheetEnvVars();
  if (missing.length > 0) return { configured: false, missing };
  return {
    configured: true,
    value: {
      clientId: readTrimmed("GOOGLE_CLIENT_ID") ?? "",
      clientSecret: readTrimmed("GOOGLE_CLIENT_SECRET") ?? "",
      refreshToken: readTrimmed("HANDOFF_SHEET_REFRESH_TOKEN") ?? "",
      spreadsheetId: readTrimmed("HANDOFF_SHEET_ID") ?? "",
      tab: readTrimmed("HANDOFF_SHEET_TAB") ?? DEFAULT_HANDOFF_SHEET_TAB,
    },
  };
}

/** True iff every required handoff-sheet variable is present and non-blank. */
export function isHandoffSheetConfigured(): boolean {
  return missingHandoffSheetEnvVars().length === 0;
}
