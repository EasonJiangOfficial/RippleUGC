/**
 * lib/sheets/handoff-config.ts — CONFIG FOR THE STAFF HANDOFF SHEET (spec Q9).
 *
 * Q9: "One shared internal sheet, staff-only." ONE spreadsheet holds every
 * PRO/MAX scheduled post; customers never see it. Q9 is also explicit that the
 * sheet id must be CONFIGURATION, not a hard-coded literal — "one shared sheet
 * today does not justify baking the id into code" — so the owner-provided id
 * lives in the environment and this module is the only reader of it.
 *
 * ═══ STATUS AS OF 2026-08-15 ══════════════════════════════════════════════
 * Spec Q4 recorded Google Sheets access as entirely NEW: no `googleapis` SDK
 * (every Google call in this repo is a hand-rolled `fetch`), no `spreadsheets`
 * OAuth scope consented anywhere, and no service account. That has since been
 * done — `HANDOFF_SHEET_REFRESH_TOKEN` is minted, scoped to
 * `https://www.googleapis.com/auth/spreadsheets`, and set in the `ripple-v2`
 * worktree's `.env.local`, on Vercel production, and on Railway
 * Scheduler-Poster. `getHandoffSheetConfig()` now returns `configured: true`
 * in those three places. Any environment still missing one of
 * `HANDOFF_SHEET_ENV_VARS` still gets `configured: false`, and the handoff
 * path still refuses LOUDLY there rather than pretending to have written a
 * row — that refusal behavior is unchanged and still the point.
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
 * VERIFIED live against the real spreadsheet on 2026-08-15 (a `spreadsheets.get`
 * call using `HANDOFF_SHEET_REFRESH_TOKEN`): the sheet ("RippleUGC x Swello —
 * Posting Queue") has exactly ONE tab. Its title is literally "Untitled", and
 * its gid is 523328449 — the same gid in the owner's sheet link. The header
 * row A1:Q1 is a 17/17 exact match, same order, with `HANDOFF_SHEET_HEADER_ROW`
 * in `lib/sheets/handoff-writer.ts`.
 *
 * The default below is deliberately still "Scheduled", NOT "Untitled" — that
 * is a real mismatch with the only tab that exists, kept on purpose. "Untitled"
 * is Google's own default name for an unrenamed tab; the owner can rename it
 * at any moment, and if this default silently followed along, a rename could
 * make appends land on the wrong (newly-"Untitled") tab without anyone
 * noticing. A loud NOT_FOUND (see client.ts's `SheetsFailureKind`) when
 * `HANDOFF_SHEET_TAB` is unset is preferable to a silent write to whatever
 * tab happens to be called Untitled. Practical effect: every real deployment
 * MUST set `HANDOFF_SHEET_TAB=Untitled` explicitly (it already is, in the
 * three environments above) — this default exists only to fail loudly if
 * that var is ever dropped, not to be relied on as a working value.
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
