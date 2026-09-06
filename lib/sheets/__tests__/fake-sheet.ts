/**
 * lib/sheets/__tests__/fake-sheet.ts — A SHEET THAT ACTUALLY SHIFTS.
 *
 * ⛔ ZERO REAL GOOGLE CALLS, EVER. `.env.local` on this machine pairs the LOCAL
 * database with the LIVE staff spreadsheet, so a test that reached the network
 * would mutate the document staff publish from. Everything here is in-memory.
 *
 * ═══ WHY A STATEFUL FAKE, AND NOT A CANNED RESPONSE ════════════════════════
 * `deleteDimension` RENUMBERS: removing row 5 moves every row below it up by
 * one. That is the entire hazard of the delete path — a batch ordered
 * ascending removes row 5 and then what used to be row 10 — and a stub that
 * returns a fixed array cannot express it. It would pass whether the code
 * sorted descending or not, which makes it worse than no test.
 *
 * So this fake holds a real mutable `rows` array, applies `deleteDimension`
 * requests IN THE ORDER GIVEN (exactly as Google does), and serves later reads
 * from the mutated array. A test then asserts on the SURVIVORS, which is a
 * property no ordering bug can fake.
 *
 * It also serves single-row A1 ranges, because the row-shift guard
 * (`refreshHandoffSheetRow`) re-reads one row immediately before each write —
 * a stub that ignored the range and returned every row would hand the guard
 * the header and make it refuse everything.
 */

/** What a test wants to know about the calls the code made. */
export interface FakeSheetCalls {
  /** Rows handed to `values:append`. */
  readonly append: unknown[][];
  /** `values:update` PUTs, with the DECODED A1 range. */
  readonly update: { range: string; values: unknown[][] }[];
  /** Decoded A1 ranges handed to `values:get`. */
  readonly reads: string[];
  /**
   * Every `deleteDimension` batch, as the 1-BASED row numbers it named, in the
   * order sent. THE assertion for the descending-order rule.
   */
  readonly deleteBatches: number[][];
  /** How many times the `sheets.properties` gid lookup was made. */
  gidLookups: number;
}

export interface FakeSheetOptions {
  /** Make every `values:update` PUT fail with a 500. */
  readonly failPut?: boolean;
  /** Make every `spreadsheets:batchUpdate` fail with a 500. */
  readonly failDelete?: boolean;
  /** The tab's numeric gid. Absent tab title => the lookup 404s. */
  readonly tabTitle?: string;
  readonly gid?: number;
  /**
   * Run just before a `values:get` is answered, with the live rows array and
   * the decoded A1 range being read — the hook that lets a test simulate
   * ANOTHER writer landing between our read and our write (a concurrent delete,
   * a staff member pasting a post_link).
   *
   * ⚠️ The RANGE is what a race test must branch on. A single-row range
   * (`Tab!A3:R3`) is the row-shift guard's re-read; an unbounded one
   * (`Tab!A:R`) is the sweep's full read that happens FIRST. Mutating on the
   * full read moves the sheet before the code has decided anything, which
   * proves nothing.
   */
  readonly beforeRead?: (rows: string[][], range: string) => void;
}

export interface FakeSheet {
  /** The live sheet. Mutated by deletes; `rows[0]` is the header, sheet row 1. */
  readonly rows: string[][];
  readonly calls: FakeSheetCalls;
  /** Drop this into `vi.stubGlobal("fetch", …)`. */
  readonly fetch: (url: unknown, init?: RequestInit) => Promise<unknown>;
}

const A1_RANGE = /^(?:.*!)?([A-Z]+)(\d+)?:([A-Z]+)(\d+)?$/;

/** Rows a `values:get` for `range` should return, 1-based and inclusive. */
function slice(rows: string[][], range: string): string[][] {
  const m = A1_RANGE.exec(range);
  if (!m) return rows;
  const from = m[2] ? Number(m[2]) : 1;
  const to = m[4] ? Number(m[4]) : rows.length;
  return rows.slice(from - 1, to);
}

function decodeRange(url: string): string {
  return decodeURIComponent(url.split("/values/")[1]?.split("?")[0] ?? "");
}

function json(status: number, body: unknown, ok = status < 400) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) };
}

export function createFakeSheet(
  initialRows: string[][],
  opts: FakeSheetOptions = {},
): FakeSheet {
  const rows = initialRows.map((row) => [...row]);
  const calls: FakeSheetCalls = {
    append: [],
    update: [],
    reads: [],
    deleteBatches: [],
    gidLookups: 0,
  };
  const tabTitle = opts.tabTitle ?? "Scheduled";
  const gid = opts.gid ?? 523328449;

  const fetch = async (url: unknown, init?: RequestInit): Promise<unknown> => {
    const u = String(url);
    const method = init?.method ?? "GET";

    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return json(200, { access_token: "ya29.token" });
    }

    if (u.includes(":batchUpdate")) {
      if (opts.failDelete) {
        return json(500, { error: { message: "backend error" } }, false);
      }
      const body = JSON.parse(String(init?.body)) as {
        requests: { deleteDimension: { range: Record<string, number> } }[];
      };
      const named = body.requests.map(
        (r) => r.deleteDimension.range.startIndex + 1,
      );
      calls.deleteBatches.push(named);
      // ⚠️ APPLIED IN THE ORDER GIVEN, exactly like Google. This is the line
      // that makes an ascending batch delete the WRONG second row.
      for (const request of body.requests) {
        const { sheetId, startIndex, endIndex } = request.deleteDimension.range;
        if (sheetId !== gid) throw new Error(`delete aimed at gid ${sheetId}`);
        rows.splice(startIndex, endIndex - startIndex);
      }
      return json(200, { replies: body.requests.map(() => ({})) });
    }

    if (u.includes(":append")) {
      const body = JSON.parse(String(init?.body)) as { values: unknown[][] };
      calls.append.push(...body.values);
      for (const row of body.values) rows.push(row.map(String));
      return json(200, { updates: { updatedRange: `${tabTitle}!A${rows.length}` } });
    }

    if (method === "PUT") {
      if (opts.failPut) {
        return json(500, { error: { message: "backend error" } }, false);
      }
      const body = JSON.parse(String(init?.body)) as { values: unknown[][] };
      const range = decodeRange(u);
      calls.update.push({ range, values: body.values });
      return json(200, { updatedRange: range });
    }

    // `spreadsheets.get?fields=sheets.properties(...)` — the gid lookup.
    if (u.includes("fields=")) {
      calls.gidLookups += 1;
      return json(200, { sheets: [{ properties: { sheetId: gid, title: tabTitle } }] });
    }

    const range = decodeRange(u);
    calls.reads.push(range);
    opts.beforeRead?.(rows, range);
    return json(200, { values: slice(rows, range) });
  };

  return { rows, calls, fetch };
}
