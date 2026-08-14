/**
 * lib/sheets/__tests__/handoff-writer.test.ts
 *
 * ⚠️ NO LIVE GOOGLE CALL IS MADE ANYWHERE IN THIS FILE. `fetch` is stubbed for
 * every test, and the config-absent tests assert that it is never even reached.
 *
 * What matters most here is the MISSING-CONFIG path. Spec Q4 records that
 * Google Sheets access is entirely new to this repo — no `googleapis` SDK, no
 * `spreadsheets` scope consented, no service account — so "not configured" is
 * the state of EVERY environment today, not an edge case. It must therefore
 * fail LOUDLY and name the variables, and it must never degrade into "publish
 * it the normal way instead", which would auto-publish a PRO/MAX post that a
 * human is supposed to publish.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  writeScheduledPostToHandoffSheet,
  HANDOFF_SHEET_COLUMNS,
  HANDOFF_SHEET_STAFF_COLUMNS,
  HANDOFF_SHEET_HEADER_ROW,
} from "../handoff-writer";
import {
  getHandoffSheetConfig,
  isHandoffSheetConfigured,
  missingHandoffSheetEnvVars,
  HANDOFF_SHEET_ENV_VARS,
  DEFAULT_HANDOFF_SHEET_TAB,
} from "../handoff-config";

const FULL_ENV = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "1zHN6qrYeL0CSFwTs3zXiVaFRIz76lptL_zdwzabgS4Y",
} as const;

const NOW = new Date("2026-08-01T12:00:00.000Z");

let fetchMock: ReturnType<typeof vi.fn>;

function configure(env: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function clearAllHandoffEnv(): void {
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  delete process.env.HANDOFF_SHEET_TAB;
}

/**
 * Google's three responses in the happy path: token, the identity read, then
 * the append.
 *
 * The READ is not optional and not a detail. `values:append` has no
 * append-if-absent, so a re-handoff — a PATCH that only removes a platform
 * re-runs the whole handoff at the SAME instant — used to put a SECOND
 * identical row in front of staff and get the video published twice. The writer
 * now looks before it writes, for every caller.
 */
function stubHappyGoogle(): void {
  fetchMock
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "ya29.token", expires_in: 3599 }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ values: [["Post ID", "Owner email", "Scheduled for (UTC)"]] }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ updates: { updatedRange: "Scheduled!A7:J7" } }),
    });
}

/** The append request, found by URL so a new call in front cannot shift it. */
function appendCall(): [string, RequestInit] {
  const call = fetchMock.mock.calls.find(([url]) => String(url).includes(":append"));
  if (!call) throw new Error("no values:append request was made");
  return call as [string, RequestInit];
}

const POST_ROW = {
  id: "post-1",
  description: "a caption",
  hashtags: "#a #b",
  firstComment: "first!",
  scheduledAt: new Date("2026-08-02T09:00:00.000Z"),
  user: { email: "creator@example.com" },
  video: { filename: "cut.mp4", storagePath: "u1/cut.mp4" },
  targets: [
    { connectedAccount: { platform: "TIKTOK", username: "tt_handle" } },
    { connectedAccount: { platform: "INSTAGRAM", username: "ig_handle" } },
  ],
};

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  clearAllHandoffEnv();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  db.scheduledPost.findUnique.mockResolvedValue(POST_ROW);
  db.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

describe("handoff sheet config", () => {
  it("reports NOT configured with nothing set, naming every variable", () => {
    expect(isHandoffSheetConfigured()).toBe(false);
    expect(missingHandoffSheetEnvVars()).toEqual([...HANDOFF_SHEET_ENV_VARS]);
  });

  it("treats a BLANK or whitespace-only value as missing", () => {
    // The shape a half-finished deployment actually produces. Treating it as
    // present is how `client_id=undefined` reached Google once already.
    configure({ ...FULL_ENV, HANDOFF_SHEET_ID: "   " });
    expect(missingHandoffSheetEnvVars()).toEqual(["HANDOFF_SHEET_ID"]);
    expect(getHandoffSheetConfig().configured).toBe(false);
  });

  it("reports only the SUBSET that is missing", () => {
    configure({ ...FULL_ENV, GOOGLE_CLIENT_SECRET: undefined });
    expect(missingHandoffSheetEnvVars()).toEqual(["GOOGLE_CLIENT_SECRET"]);
  });

  it("defaults the tab, trims values, and never bakes the sheet id into code", () => {
    // Q9: the sheet id must be CONFIGURATION, not a literal.
    configure({ ...FULL_ENV, HANDOFF_SHEET_ID: `  ${FULL_ENV.HANDOFF_SHEET_ID}  ` });
    const config = getHandoffSheetConfig();
    expect(config.configured).toBe(true);
    if (!config.configured) throw new Error("unreachable");
    expect(config.value.spreadsheetId).toBe(FULL_ENV.HANDOFF_SHEET_ID);
    expect(config.value.tab).toBe(DEFAULT_HANDOFF_SHEET_TAB);
  });

  it("honours an explicit HANDOFF_SHEET_TAB", () => {
    configure({ ...FULL_ENV, HANDOFF_SHEET_TAB: "Fulfilment" });
    const config = getHandoffSheetConfig();
    if (!config.configured) throw new Error("expected configured");
    expect(config.value.tab).toBe("Fulfilment");
  });
});

describe("writeScheduledPostToHandoffSheet — missing config fails LOUDLY", () => {
  it("refuses with NOT_CONFIGURED, naming the variables, before any I/O", async () => {
    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("NOT_CONFIGURED");
    expect(result.missing).toEqual([...HANDOFF_SHEET_ENV_VARS]);
    for (const name of HANDOFF_SHEET_ENV_VARS) {
      expect(result.error).toContain(name);
    }

    // Not a single call to Google, and not a single DB read: the answer is
    // instant and free, which matters because this is the state of every
    // environment that exists today.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.scheduledPost.findUnique).not.toHaveBeenCalled();
  });

  it("says the post was NOT handed off and will NOT auto-publish", async () => {
    // The message is the operator's whole picture of the failure. It has to
    // state the post's actual end state, because the safe end state here looks
    // alarming (a scheduled post that will never publish itself) and an
    // operator who misreads it might "fix" it by clearing the marker.
    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toMatch(/NOT handed off/i);
    expect(result.error).toMatch(/NOT auto-publish/i);
    expect(result.error).toMatch(/SHEET_PENDING/);
  });

  it("NEVER marks the row written when the config is missing", async () => {
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("writeScheduledPostToHandoffSheet — the happy path", () => {
  beforeEach(() => configure(FULL_ENV));

  it("appends one row in the pinned column order and stamps SHEET_WRITTEN", async () => {
    stubHappyGoogle();

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.updatedRange).toBe("Scheduled!A7:J7");

    const [, appendInit] = appendCall();
    const body = JSON.parse(String(appendInit.body)) as { values: unknown[][] };
    expect(body.values).toHaveLength(1);
    // Column count must match the header staff typed once, or every value
    // shifts under the wrong heading.
    expect(body.values[0]).toHaveLength(HANDOFF_SHEET_COLUMNS.length);
    expect(body.values[0]).toEqual([
      "post-1",
      "creator@example.com",
      "2026-08-02T09:00:00.000Z",
      "INSTAGRAM (@ig_handle), TIKTOK (@tt_handle)",
      "a caption",
      "#a #b",
      "first!",
      "cut.mp4",
      "u1/cut.mp4",
      NOW.toISOString(),
    ]);

    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: "post-1", publishHandoff: "SHEET_PENDING" },
      data: { publishHandoff: "SHEET_WRITTEN", publishHandoffAt: NOW },
    });
  });

  it("STOPS at column J — the two staff columns are never overwritten", async () => {
    // ⛔ Ripple writes A–J; a staff member writes K ("Posted at (UTC)") and L
    // ("Post URLs"). `values:append` writes as many cells as it is given, so
    // adding the staff columns to this payload — even as empty strings — would
    // BLANK a staff member's answer every time a row is re-appended, and the
    // write-back sweep would then report the post as never published.
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);

    const [, appendInit] = appendCall();
    const body = JSON.parse(String(appendInit.body)) as { values: unknown[][] };
    expect(body.values[0]).toHaveLength(HANDOFF_SHEET_COLUMNS.length);
    // And the header a human types is genuinely WIDER than what we send.
    expect(HANDOFF_SHEET_HEADER_ROW.length).toBeGreaterThan(
      HANDOFF_SHEET_COLUMNS.length,
    );
    expect(
      HANDOFF_SHEET_HEADER_ROW.slice(
        HANDOFF_SHEET_COLUMNS.length,
        HANDOFF_SHEET_COLUMNS.length + HANDOFF_SHEET_STAFF_COLUMNS.length,
      ),
    ).toEqual([...HANDOFF_SHEET_STAFF_COLUMNS]);
  });

  it("sends RAW, not USER_ENTERED — a caption starting with `=` is not a formula", async () => {
    // Formula injection into a document staff open every day. USER_ENTERED
    // would evaluate `=IMPORTXML(...)` in a cell.
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    const [appendUrl] = appendCall();
    expect(appendUrl).toContain("valueInputOption=RAW");
    expect(appendUrl).not.toContain("USER_ENTERED");
    expect(appendUrl).toContain("insertDataOption=INSERT_ROWS");
  });
});

describe("writeScheduledPostToHandoffSheet — provider failures", () => {
  beforeEach(() => configure(FULL_ENV));

  it("classifies a dead refresh token as AUTH and writes nothing", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({
        error: "invalid_grant",
        error_description: "Token has been expired or revoked.",
      }),
    });

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("AUTH");
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("classifies a missing spreadsheet as NOT_FOUND", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.token" }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ error: { message: "Requested entity was not found." } }),
      });

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("NOT_FOUND");
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("classifies a network failure as TRANSIENT rather than throwing", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("TRANSIENT");
  });

  it("refuses POST_UNAVAILABLE when the row has vanished", async () => {
    db.scheduledPost.findUnique.mockResolvedValueOnce(null);
    const result = await writeScheduledPostToHandoffSheet("gone", NOW);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("POST_UNAVAILABLE");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
