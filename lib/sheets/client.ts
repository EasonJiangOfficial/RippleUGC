/**
 * lib/sheets/client.ts — the Google Sheets v4 wire calls, hand-rolled.
 *
 * Follows this repo's ESTABLISHED Google convention rather than introducing an
 * SDK: `lib/drive/access-token.ts` and `lib/drive/folder-metadata.ts` both talk
 * to Google with bare `fetch` against the documented REST endpoints, and
 * `package.json` carries no `googleapis` dependency. Adding one for a single
 * `values:append` call would pull a very large tree into a worker bundle to
 * save about twenty lines.
 *
 * NEVER THROWS on a provider failure — every function returns a structured
 * result. The handoff path needs to distinguish "config is wrong" (an operator
 * fixes it) from "Google said no" (retry / escalate) from "success", and an
 * exception carrying a stringly-typed message cannot express that.
 *
 * PRISMA/FETCH-ONLY — see `handoff-config.ts`'s header for why.
 */
import type { HandoffSheetConfig } from "./handoff-config";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

/**
 * How long to wait on Google before giving up. A handoff runs inside a user's
 * schedule request, and two of the scheduling hook call sites run under an
 * advisory lock with a 10s timeout (spec: "Build constraints discovered during
 * the scheduling refactor", item 2 — a step placed there must not perform slow
 * I/O). 8s leaves headroom under that ceiling for both calls combined to fail
 * fast rather than hold the lock to its own expiry.
 */
const REQUEST_TIMEOUT_MS = 8_000;

export type SheetsFailureKind =
  /** Google rejected our OAuth client or the refresh token. An operator fixes it. */
  | "AUTH"
  /** The spreadsheet or tab does not exist, or we lack access to it. */
  | "NOT_FOUND"
  /** Anything else: 5xx, rate limit, timeout, network. Retryable. */
  | "TRANSIENT"
  /**
   * The live sheet's header row no longer matches the columns this code
   * expects at their expected positions (owner reordered/renamed/deleted a
   * column). NOT retryable — an operator must reconcile the sheet or the code.
   * See `findHandoffSheetHeaderMismatch` in ./handoff-writer.ts. Refusing here
   * is what makes "column indices stay derived from the header, never a
   * literal" an ENFORCED property instead of a comment: a drifted header fails
   * loudly instead of silently writing a value under the wrong heading.
   */
  | "SCHEMA_MISMATCH";

export type SheetsResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly kind: SheetsFailureKind;
      readonly error: string;
    };

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Exchange the staff refresh token for a short-lived access token.
 *
 * Mirrors `refreshDriveTokenFromGoogle` — including its hard-won lesson that a
 * blank `client_id` must never reach Google (it answers `invalid_client — The
 * OAuth client was not found`, which sends investigators to Google Cloud
 * Console instead of to the unset variable). Here the blank case cannot occur:
 * `getHandoffSheetConfig()` refuses to produce a config with any blank field.
 */
export async function getHandoffAccessToken(
  config: HandoffSheetConfig,
): Promise<SheetsResult<string>> {
  let res: Response;
  try {
    res = await fetchWithTimeout(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: config.refreshToken,
        grant_type: "refresh_token",
      }),
    });
  } catch (err) {
    return {
      ok: false,
      kind: "TRANSIENT",
      error: `Google token request failed: ${describe(err)}`,
    };
  }

  const body = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    error?: unknown;
    error_description?: unknown;
  } | null;

  if (!res.ok) {
    const code = typeof body?.error === "string" ? body.error : String(res.status);
    const detail =
      typeof body?.error_description === "string" ? body.error_description : "";
    // `invalid_grant` = the staff refresh token is revoked/expired. `invalid_client`
    // = GOOGLE_CLIENT_ID/SECRET are wrong for this token. Both need a human, and
    // no amount of retrying fixes either.
    const kind: SheetsFailureKind =
      code === "invalid_grant" || code === "invalid_client" || res.status === 401
        ? "AUTH"
        : "TRANSIENT";
    return {
      ok: false,
      kind,
      error: `Google token refresh failed: ${code}${detail ? ` — ${detail}` : ""}`,
    };
  }

  const token = body?.access_token;
  if (typeof token !== "string" || token.length === 0) {
    return {
      ok: false,
      kind: "TRANSIENT",
      error: "Google token refresh returned no access_token",
    };
  }
  return { ok: true, value: token };
}

export interface AppendedRow {
  /** e.g. `Scheduled!A7:H7` — where Google actually put it. Stored as evidence. */
  readonly updatedRange: string;
}

/**
 * Append ONE row to the configured sheet+tab via `values:append`.
 *
 * `valueInputOption=RAW` is deliberate: `USER_ENTERED` makes Sheets interpret
 * cell contents as formulas, so a post description beginning with `=` would be
 * evaluated — a formula-injection vector in a document staff open every day.
 * RAW stores exactly the characters we send.
 *
 * `insertDataOption=INSERT_ROWS` appends a new row rather than overwriting
 * whatever happens to sit below the current data block.
 */
export async function appendHandoffSheetRow(
  config: HandoffSheetConfig,
  accessToken: string,
  values: readonly (string | number)[],
): Promise<SheetsResult<AppendedRow>> {
  const range = encodeURIComponent(`${config.tab}!A1`);
  const url =
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}` +
    `/values/${range}:append` +
    `?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;

  let res: Response;
  try {
    res = await fetchWithTimeout(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ values: [values] }),
    });
  } catch (err) {
    return {
      ok: false,
      kind: "TRANSIENT",
      error: `Sheets append request failed: ${describe(err)}`,
    };
  }

  const body = (await res.json().catch(() => null)) as {
    updates?: { updatedRange?: unknown };
    error?: { message?: unknown; status?: unknown };
  } | null;

  if (!res.ok) {
    const message =
      typeof body?.error?.message === "string"
        ? body.error.message
        : `HTTP ${res.status}`;
    const kind: SheetsFailureKind =
      res.status === 401 || res.status === 403
        ? "AUTH"
        : res.status === 404
          ? "NOT_FOUND"
          : "TRANSIENT";
    return { ok: false, kind, error: `Sheets append rejected: ${message}` };
  }

  const updatedRange = body?.updates?.updatedRange;
  return {
    ok: true,
    value: {
      updatedRange: typeof updatedRange === "string" ? updatedRange : "",
    },
  };
}

/**
 * Overwrite ONE already-existing range via `values:update` (HTTP PUT).
 *
 * ═══ WHY A WRITE THAT IS NOT AN APPEND EXISTS ══════════════════════════════
 * `values:append` can only ADD rows, so a row that stops being true — a post
 * rescheduled to a different slot — stayed in front of staff forever, reading
 * the old time with a blank "Posted at". Staff published the old row AND the
 * new one: the same video posted twice. Retracting the stale row needs a write
 * addressed at a ROW that already exists, which only `values:update` can do.
 *
 * `valueInputOption=RAW` for the same reason as the append: never let a cell we
 * write be evaluated as a formula.
 *
 * ⛔ The caller decides the range, and it must NEVER be one of the two STAFF
 * columns — the write-back reads those, and overwriting one would either forge
 * a publication or erase a real one.
 */
export async function updateHandoffSheetRange(
  config: HandoffSheetConfig,
  accessToken: string,
  range: string,
  values: readonly (string | number)[][],
): Promise<SheetsResult<AppendedRow>> {
  const url =
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}` +
    `/values/${encodeURIComponent(range)}` +
    `?valueInputOption=RAW`;

  let res: Response;
  try {
    res = await fetchWithTimeout(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ values }),
    });
  } catch (err) {
    return {
      ok: false,
      kind: "TRANSIENT",
      error: `Sheets update request failed: ${describe(err)}`,
    };
  }

  const body = (await res.json().catch(() => null)) as {
    updatedRange?: unknown;
    error?: { message?: unknown };
  } | null;

  if (!res.ok) {
    const message =
      typeof body?.error?.message === "string"
        ? body.error.message
        : `HTTP ${res.status}`;
    const kind: SheetsFailureKind =
      res.status === 401 || res.status === 403
        ? "AUTH"
        : res.status === 404
          ? "NOT_FOUND"
          : "TRANSIENT";
    return { ok: false, kind, error: `Sheets update rejected: ${message}` };
  }

  const updatedRange = body?.updatedRange;
  return {
    ok: true,
    value: { updatedRange: typeof updatedRange === "string" ? updatedRange : "" },
  };
}

/**
 * Read a rectangular range back out of the configured sheet via `values:get`.
 *
 * ═══ WHY A READ EXISTS AT ALL ══════════════════════════════════════════════
 * Purely so the RECOVERY sweep can be idempotent. `values:append` is not: a
 * retry after a lost response appends a SECOND row, and a duplicate row in a
 * queue humans publish from is a duplicate POST. There is no append-if-absent
 * primitive in the Sheets API and no conditional-write header, so the only way
 * to make "did my earlier append actually land?" answerable is to look.
 *
 * `majorDimension=ROWS` and `valueRenderOption=UNFORMATTED_VALUE` are explicit:
 * the default render option applies the sheet's display formatting, which would
 * turn the ISO timestamp we wrote into whatever date format the staff member
 * last picked — and the sweep's identity check compares that string.
 *
 * Trailing empty cells are omitted by Google (a row whose later columns are
 * blank comes back SHORT), so callers must index defensively rather than assume
 * a fixed width.
 */
export async function getHandoffSheetValues(
  config: HandoffSheetConfig,
  accessToken: string,
  range: string,
): Promise<SheetsResult<string[][]>> {
  const url =
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}` +
    `/values/${encodeURIComponent(range)}` +
    `?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE`;

  let res: Response;
  try {
    res = await fetchWithTimeout(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (err) {
    return {
      ok: false,
      kind: "TRANSIENT",
      error: `Sheets read request failed: ${describe(err)}`,
    };
  }

  const body = (await res.json().catch(() => null)) as {
    values?: unknown;
    error?: { message?: unknown };
  } | null;

  if (!res.ok) {
    const message =
      typeof body?.error?.message === "string"
        ? body.error.message
        : `HTTP ${res.status}`;
    const kind: SheetsFailureKind =
      res.status === 401 || res.status === 403
        ? "AUTH"
        : res.status === 404
          ? "NOT_FOUND"
          : "TRANSIENT";
    return { ok: false, kind, error: `Sheets read rejected: ${message}` };
  }

  // An EMPTY range legitimately omits `values` entirely — that is "the sheet has
  // no rows yet", not a failure. Everything is coerced to a string because
  // UNFORMATTED_VALUE returns numbers/booleans for cells Sheets typed itself.
  const rows = Array.isArray(body?.values) ? (body.values as unknown[]) : [];
  return {
    ok: true,
    value: rows.map((row) =>
      Array.isArray(row) ? row.map((cell) => (cell == null ? "" : String(cell))) : [],
    ),
  };
}

/**
 * ═══ THE TAB'S NUMERIC gid ═════════════════════════════════════════════════
 *
 * `values:*` addresses a tab BY TITLE. `spreadsheets:batchUpdate` — the only
 * endpoint that can REMOVE a row — addresses it by the numeric `sheetId` (the
 * `gid` in the sheet's own URL), and there is no title form. So a delete needs
 * a lookup the other three primitives never did.
 *
 * ⛔ NOT HARDCODED, even though the owner's tab gid is known to be 523328449
 * (recorded in `handoff-config.ts`'s docblock). A literal gid is a literal
 * spreadsheet id by another name, and Q9 is explicit that the sheet must be
 * configuration. Worse, a wrong-but-plausible gid does not fail loudly: it
 * deletes rows out of a DIFFERENT tab.
 *
 * Cached per (spreadsheet, tab) because a tab's gid is stable for the life of
 * the tab, and a delete otherwise pays two round trips instead of one. The
 * entry is EVICTED whenever a batchUpdate using it is rejected, so the one way
 * the cache can go stale — the owner deletes the tab and recreates it under
 * the same title, which mints a new gid — self-heals on the next attempt
 * instead of failing forever.
 */
const handoffTabIdCache = new Map<string, number>();

function tabCacheKey(config: HandoffSheetConfig): string {
  return `${config.spreadsheetId}\u0000${config.tab}`;
}

/** Drop every cached gid. Exported for tests, which reuse one spreadsheet id. */
export function clearHandoffSheetTabIdCache(): void {
  handoffTabIdCache.clear();
}

export async function getHandoffSheetTabId(
  config: HandoffSheetConfig,
  accessToken: string,
): Promise<SheetsResult<number>> {
  const cached = handoffTabIdCache.get(tabCacheKey(config));
  if (cached !== undefined) return { ok: true, value: cached };

  // `fields` is a projection, not an optimisation: without it Google returns
  // EVERY cell of the spreadsheet, which for the staff queue is megabytes.
  const url =
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}` +
    `?fields=${encodeURIComponent("sheets.properties(sheetId,title)")}`;

  let res: Response;
  try {
    res = await fetchWithTimeout(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (err) {
    return {
      ok: false,
      kind: "TRANSIENT",
      error: `Sheets metadata request failed: ${describe(err)}`,
    };
  }

  const body = (await res.json().catch(() => null)) as {
    sheets?: unknown;
    error?: { message?: unknown };
  } | null;

  if (!res.ok) {
    const message =
      typeof body?.error?.message === "string"
        ? body.error.message
        : `HTTP ${res.status}`;
    const kind: SheetsFailureKind =
      res.status === 401 || res.status === 403
        ? "AUTH"
        : res.status === 404
          ? "NOT_FOUND"
          : "TRANSIENT";
    return { ok: false, kind, error: `Sheets metadata rejected: ${message}` };
  }

  const sheets = Array.isArray(body?.sheets) ? (body.sheets as unknown[]) : [];
  for (const sheet of sheets) {
    const props = (sheet as { properties?: { sheetId?: unknown; title?: unknown } })
      ?.properties;
    if (typeof props?.title !== "string" || props.title !== config.tab) continue;
    if (typeof props.sheetId !== "number") break;
    handoffTabIdCache.set(tabCacheKey(config), props.sheetId);
    return { ok: true, value: props.sheetId };
  }

  // NOT_FOUND, never a guess. Falling back to "the first tab" is how a delete
  // lands in the wrong document — see `DEFAULT_HANDOFF_SHEET_TAB`'s docblock
  // for the same reasoning applied to the tab title.
  return {
    ok: false,
    kind: "NOT_FOUND",
    error:
      `The handoff spreadsheet has no tab titled "${config.tab}", so its ` +
      `numeric sheetId could not be resolved and no row was deleted. ` +
      `Set HANDOFF_SHEET_TAB to the tab's real title.`,
  };
}

/**
 * REMOVE whole rows from the configured tab via `spreadsheets:batchUpdate`.
 *
 * ═══ ⚠️ DESCENDING ORDER IS THE ENTIRE CONTRACT ════════════════════════════
 * `deleteDimension` renumbers as it goes: delete row 5 and every row below it
 * moves UP by one. A batch that says "delete 5, then 9" therefore removes row
 * 5 and then what USED to be row 10 — a different creator's post, silently.
 * Google applies the requests in the order given, so the sort below is the
 * only thing standing between this function and that outcome.
 *
 * The sort lives HERE rather than in the caller on purpose: a caller that
 * forgets it produces no error, no failed write and no alert — just a wrong
 * row gone. Making it structurally impossible to call this wrongly is cheaper
 * than a comment asking every future caller to remember. Duplicates are
 * collapsed for the same reason: the same row number twice would delete two
 * rows.
 *
 * Row numbers are 1-BASED (what `HandoffSheetStaffRow.rowNumber` carries) and
 * `deleteDimension` is 0-based half-open, hence `startIndex = n - 1`.
 *
 * ⛔ ROW 1 IS REFUSED. It is the header, and every read in this module derives
 * its column indices from it (`findHandoffSheetHeaderMismatch`). Deleting it
 * would not fail — it would shift the whole sheet under a header that is now
 * the first data row.
 */
export async function deleteHandoffSheetRows(
  config: HandoffSheetConfig,
  accessToken: string,
  rowNumbers: readonly number[],
): Promise<SheetsResult<number>> {
  const rows = [...new Set(rowNumbers)].sort((a, b) => b - a);
  if (rows.length === 0) return { ok: true, value: 0 };

  const bad = rows.filter((n) => !Number.isInteger(n) || n < 2);
  if (bad.length > 0) {
    return {
      ok: false,
      kind: "NOT_FOUND",
      error:
        `Refusing to delete sheet row(s) ${bad.join(", ")}: row 1 is the header ` +
        `every column index is derived from, and a non-integer row number is a ` +
        `bug upstream. Nothing was deleted.`,
    };
  }

  const tabId = await getHandoffSheetTabId(config, accessToken);
  if (!tabId.ok) return tabId;

  const url =
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}:batchUpdate`;

  let res: Response;
  try {
    res = await fetchWithTimeout(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requests: rows.map((rowNumber) => ({
          deleteDimension: {
            range: {
              sheetId: tabId.value,
              dimension: "ROWS",
              startIndex: rowNumber - 1,
              endIndex: rowNumber,
            },
          },
        })),
      }),
    });
  } catch (err) {
    return {
      ok: false,
      kind: "TRANSIENT",
      error: `Sheets delete request failed: ${describe(err)}`,
    };
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: { message?: unknown };
    } | null;
    const message =
      typeof body?.error?.message === "string"
        ? body.error.message
        : `HTTP ${res.status}`;
    // A stale cached gid (tab deleted and recreated under the same title) is
    // one of the ways this 400s. Evicting makes the retry re-resolve.
    handoffTabIdCache.delete(tabCacheKey(config));
    const kind: SheetsFailureKind =
      res.status === 401 || res.status === 403
        ? "AUTH"
        : res.status === 404
          ? "NOT_FOUND"
          : "TRANSIENT";
    return { ok: false, kind, error: `Sheets delete rejected: ${message}` };
  }

  // A batchUpdate is ALL-OR-NOTHING (Google applies the whole request list or
  // none of it), so an acknowledged 200 means every row in `rows` is gone —
  // there is no partial-success state to reconcile.
  return { ok: true, value: rows.length };
}

function describe(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}
