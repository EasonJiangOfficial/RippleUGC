/**
 * lib/sheets/__tests__/handoff-writer.test.ts
 *
 * ⚠️ NO LIVE GOOGLE CALL IS MADE ANYWHERE IN THIS FILE. `fetch` is stubbed for
 * every test, and the config-absent tests assert that it is never even reached.
 *
 * What matters most here is the MISSING-CONFIG path (spec Q4) and, since
 * 2026-08-14, the REMAP onto the owner's own 17-column staff sheet: the exact
 * column order the append writes, which columns Ripple must NEVER write into,
 * and the DST-correct ET<->UTC round trip that replaced a single UTC cell.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The link contract uses an HTTPS app origin; sealed QA intentionally uses HTTP.
// Stub only this pure URL source, never the safety preload or network transport.
vi.mock("@/lib/email/app-url", () => ({ appUrl: () => "https://app.example.invalid" }));

const db = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  writeScheduledPostToHandoffSheet,
  HANDOFF_SHEET_HEADER_ROW,
  DROPPED_HANDOFF_COLUMNS,
  RIPPLE_NEVER_WRITE_COLUMNS,
  findHandoffSheetHeaderMismatch,
  handoffSheetIdentityRange,
  handoffSheetWritebackRange,
  alignHandoffSheetRow,
  padHandoffAppendForLiveHeader,
  liveHandoffColumnLetter,
  utcToEtCells,
  etCellsToUtc,
  handoffSheetRowKey,
  readHandoffRowIdentity,
  uniqueSortedHandoffTargets,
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
 * Google's three responses in the happy path: token, the identity read
 * (existing rows, for "look before you write"), then the append.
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
      json: async () => ({ values: [[...HANDOFF_SHEET_HEADER_ROW]] }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ updates: { updatedRange: "Scheduled!A7:Q7" } }),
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
  publishTransport: null,
  publishHandoff: "SHEET_PENDING",
  description: "a caption",
  hashtags: "#a #b",
  scheduledAt: new Date("2026-08-02T09:00:00.000Z"),
  user: { email: "creator@example.com", name: "Ozzy" },
  video: { id: "video-1", filename: "cut.mp4", storagePath: "u1/cut.mp4" },
  targets: [
    { connectedAccount: { platform: "TIKTOK", username: "tt_handle" } },
    { connectedAccount: { platform: "INSTAGRAM", username: "ig_handle" } },
  ],
};

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  clearAllHandoffEnv();
  process.env.NEXTAUTH_SECRET = "test-secret";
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
    configure({ ...FULL_ENV, HANDOFF_SHEET_ID: "   " });
    expect(missingHandoffSheetEnvVars()).toEqual(["HANDOFF_SHEET_ID"]);
    expect(getHandoffSheetConfig().configured).toBe(false);
  });

  it("reports only the SUBSET that is missing", () => {
    configure({ ...FULL_ENV, GOOGLE_CLIENT_SECRET: undefined });
    expect(missingHandoffSheetEnvVars()).toEqual(["GOOGLE_CLIENT_SECRET"]);
  });

  it("defaults the tab, trims values, and never bakes the sheet id into code", () => {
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

describe("the owner's live header — pinned character for character", () => {
  it("matches the header confirmed against the live sheet, 30 columns, A–AD", () => {
    expect([...HANDOFF_SHEET_HEADER_ROW]).toEqual([
      "submitted_at",
      "creator_name",
      "platform",
      "account_handle",
      "video_url",
      "caption",
      "sound_url",
      "post_date",
      "post_time_et",
      "status",
      "post_link",
      "notes",
      "post_id",
      "hashtags",
      "ripple_status",
      "handed_off",
      "yt_made_for_kids",
      "tt_your_brand",
      "tt_branded_content",
      "cover_url",
      "first_comment",
      "yt_title",
      "yt_privacy",
      "yt_category_id",
      "ig_trial_reel",
      "tt_privacy",
      "tt_allow_comment",
      "tt_allow_duet",
      "tt_allow_stitch",
      // MOVED 2026-09-05: appended at AD. The 29 above are still the live
      // sheet character for character; this one is Ripple's own identity cell
      // and the operator has to type its heading once, exactly like the
      // thirteen posting-parameter headings before it.
      "slot_utc",
    ]);
  });

  it("does not carry creator_email — that column is gone", () => {
    expect(HANDOFF_SHEET_HEADER_ROW.includes("creator_email" as never)).toBe(
      false,
    );
    // MOVED 2026-09-05 (29 -> 30): `slot_utc` was appended at AD as the row's
    // exact identity cell. boosted-rail-09 / boosted-writeback-02 — the ET
    // pair folds the America/New_York fall-back hour onto ONE wall minute, so
    // 05:30Z and 06:30Z on 2026-11-01 both read "01:30" and the later post
    // could never be settled. Adding a column, not widening one, is what keeps
    // every letter staff already work from untouched.
    expect(HANDOFF_SHEET_HEADER_ROW).toHaveLength(30);
  });

  it("appends the Ripple columns AFTER his 12, never before", () => {
    expect(HANDOFF_SHEET_HEADER_ROW.slice(0, 12)).toEqual([
      "submitted_at",
      "creator_name",
      "platform",
      "account_handle",
      "video_url",
      "caption",
      "sound_url",
      "post_date",
      "post_time_et",
      "status",
      "post_link",
      "notes",
    ]);
    expect(HANDOFF_SHEET_HEADER_ROW.slice(12, 16)).toEqual([
      "post_id",
      "hashtags",
      "ripple_status",
      "handed_off",
    ]);
    // The posting parameters were appended after those four in turn, so every
    // letter staff already work from (A–P) is untouched. COMPLIANCE FIRST in
    // the new block — Q, R, S — never buried at the far right.
    expect(HANDOFF_SHEET_HEADER_ROW.slice(16, 19)).toEqual([
      "yt_made_for_kids",
      "tt_your_brand",
      "tt_branded_content",
    ]);
    // …and `slot_utc` is appended after THOSE, last of all, so nothing the
    // owner or the posting-parameter block already occupies moves.
    expect(HANDOFF_SHEET_HEADER_ROW[HANDOFF_SHEET_HEADER_ROW.length - 1]).toBe(
      "slot_utc",
    );
  });

  it("widens the write-back read to A:R so a duplicate leftover creator_email cannot hide handed_off", () => {
    // A:AF — two past the 30th column (AD), the same two-column margin that
    // survives a duplicate leftover creator_email. Multi-letter, which is the
    // whole reason `columnLetter` had to stop throwing past Z.
    expect(handoffSheetWritebackRange("Scheduled")).toBe("Scheduled!A:AF");
    // MOVED 2026-09-05: the identity is no longer H..M. `slot_utc` (AD) is the
    // cell the sweeps actually key on, so the identity SPAN now runs H:AD.
    expect(handoffSheetIdentityRange("Scheduled")).toBe("Scheduled!H:AD");
    expect(handoffSheetWritebackRange("Fulfilment")).toBe("Fulfilment!A:AF");
  });
});

describe("findHandoffSheetHeaderMismatch — fails loudly rather than writing into the wrong cell", () => {
  it("accepts the real header, in full or in a partial slice", () => {
    expect(findHandoffSheetHeaderMismatch([...HANDOFF_SHEET_HEADER_ROW])).toBeNull();
    // A short row (owner hasn't typed the appended header text yet) is fine —
    // only a cell that IS present and reads something else is a failure.
    expect(findHandoffSheetHeaderMismatch(HANDOFF_SHEET_HEADER_ROW.slice(0, 12))).toBeNull();
    // A slice starting mid-sheet, checked at its real offset.
    expect(
      findHandoffSheetHeaderMismatch(["post_date", "post_time_et"], 7),
    ).toBeNull();
  });

  it("accepts a live header that still has the dropped creator_email column", () => {
    const live = [
      "submitted_at",
      "creator_name",
      "creator_email",
      ...HANDOFF_SHEET_HEADER_ROW.slice(2),
    ];
    expect(live).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length + 1);
    expect(findHandoffSheetHeaderMismatch(live)).toBeNull();
  });

  it("refuses a renamed column, naming the letter and both values", () => {
    const drifted: string[] = [...HANDOFF_SHEET_HEADER_ROW];
    drifted[12] = "Post ID"; // owner renames post_id back to something else
    const mismatch = findHandoffSheetHeaderMismatch(drifted);
    expect(mismatch).toContain("column M");
    expect(mismatch).toContain('"Post ID"');
    expect(mismatch).toContain('"post_id"');
  });

  it("refuses a REORDERED column just as loudly as a renamed one", () => {
    const reordered = [...HANDOFF_SHEET_HEADER_ROW];
    [reordered[9], reordered[10]] = [reordered[10], reordered[9]]; // status <-> post_link
    expect(findHandoffSheetHeaderMismatch(reordered)).toContain("column J");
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
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.scheduledPost.findUnique).not.toHaveBeenCalled();
  });

  it("NEVER marks the row written when the config is missing", async () => {
    await writeScheduledPostToHandoffSheet("post-1", NOW);
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("writeScheduledPostToHandoffSheet — the happy path", () => {
  beforeEach(() => configure(FULL_ENV));

  it("appends one row in the owner's pinned column order and stamps SHEET_WRITTEN", async () => {
    stubHappyGoogle();

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.updatedRange).toBe("Scheduled!A7:Q7");

    const [, appendInit] = appendCall();
    const body = JSON.parse(String(appendInit.body)) as { values: unknown[][] };
    expect(body.values).toHaveLength(1);
    // ALWAYS the full 16-column width — nothing after `handed_off` is trailing
    // anymore, so nothing is omitted.
    expect(body.values[0]).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length);

    const row = body.values[0] as string[];
    const headerNames: readonly string[] = HANDOFF_SHEET_HEADER_ROW;
    const at = (name: string) => row[headerNames.indexOf(name)];
    expect(at("submitted_at")).toBe(""); // staff's own column — never Ripple's
    expect(at("creator_name")).toBe("Ozzy");
    expect(at("platform")).toBe("Instagram, TikTok");
    expect(at("account_handle")).toBe("@ig_handle, @tt_handle");
    expect(at("video_url")).toContain("/api/posts/handoff-video/");
    expect(at("caption")).toBe("a caption");
    expect(at("sound_url")).toBe(""); // staff/editor column
    // 2026-08-02T09:00:00Z is EDT (UTC-4) — 05:00 local.
    expect(at("post_date")).toBe("2026-08-02");
    expect(at("post_time_et")).toBe("05:00");
    expect(at("status")).toBe(""); // staff column
    expect(at("post_link")).toBe(""); // staff column, and the published signal
    expect(at("notes")).toBe(""); // staff column — never Ripple's
    expect(at("post_id")).toBe("post-1");
    expect(at("hashtags")).toBe("#a #b");
    expect(at("ripple_status")).toBe(""); // blank = live; only retraction writes this
    expect(at("handed_off")).toBe(NOW.toISOString());
    // ⛳ THE ROW'S EXACT IDENTITY (AD). `post_date`/`post_time_et` above are
    // the SAME moment for a human; this is the same moment for the sweeps,
    // unfolded and unrounded — see `readHandoffRowIdentity`.
    expect(at("slot_utc")).toBe("2026-08-02T09:00:00.000Z");

    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: "post-1", publishHandoff: "SHEET_PENDING", publishTransport: null },
      data: { publishHandoff: "SHEET_WRITTEN", publishHandoffAt: NOW },
    });
  });

  it("never selects creator email and never writes it", async () => {
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);

    const select = db.scheduledPost.findUnique.mock.calls[0]?.[0]?.select as {
      user: { select: Record<string, boolean> };
    };
    expect(select.user.select).toEqual({ name: true });
    expect(select.user.select).not.toHaveProperty("email");

    const [, appendInit] = appendCall();
    const body = JSON.parse(String(appendInit.body)) as { values: unknown[][] };
    const row = body.values[0] as string[];
    expect(row).not.toContain("creator@example.com");
    expect(DROPPED_HANDOFF_COLUMNS).toEqual(["creator_email"]);
  });

  it("pads an empty cell when the live sheet still has creator_email", () => {
    const live = [
      "submitted_at",
      "creator_name",
      "creator_email",
      ...HANDOFF_SHEET_HEADER_ROW.slice(2),
    ];
    const canonical = HANDOFF_SHEET_HEADER_ROW.map((name) =>
      name === "creator_name" ? "Ozzy" : name === "platform" ? "TikTok" : "",
    );
    const padded = padHandoffAppendForLiveHeader(canonical, live);
    expect(padded).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length + 1);
    expect(padded[2]).toBe("");
    expect(padded[3]).toBe("TikTok");
  });

  it("addresses writes by the live letter, not the 16-col canonical letter", () => {
    const live = [
      "submitted_at",
      "creator_name",
      "creator_email",
      ...HANDOFF_SHEET_HEADER_ROW.slice(2),
    ];
    expect(liveHandoffColumnLetter("ripple_status", live)).toBe("P");
    expect(liveHandoffColumnLetter("hashtags", live)).toBe("O");
    expect(liveHandoffColumnLetter("handed_off", live)).toBe("Q");
    expect(liveHandoffColumnLetter("platform", live)).toBe("D");
    // Canonical 16-col sheet — leftover column gone, letters unshift.
    expect(liveHandoffColumnLetter("ripple_status", [...HANDOFF_SHEET_HEADER_ROW])).toBe(
      "O",
    );
    expect(liveHandoffColumnLetter("hashtags", [...HANDOFF_SHEET_HEADER_ROW])).toBe(
      "N",
    );
  });

  it("missing creator_email column: align and pad are no-ops", () => {
    const header = [...HANDOFF_SHEET_HEADER_ROW];
    const row = header.map((name) => (name === "creator_name" ? "Ozzy" : ""));
    expect(alignHandoffSheetRow(row, header)).toEqual(row);
    expect(padHandoffAppendForLiveHeader(row, header)).toEqual(row);
    expect(findHandoffSheetHeaderMismatch(header)).toBeNull();
  });

  it("empty leftover email cell is stripped on read and padded blank on write", () => {
    const live = [
      "submitted_at",
      "creator_name",
      "creator_email",
      ...HANDOFF_SHEET_HEADER_ROW.slice(2),
    ];
    const row = live.map((name) => {
      if (name === "creator_name") return "Ozzy";
      if (name === "platform") return "TikTok";
      return "";
    });
    const aligned = alignHandoffSheetRow(row, live);
    expect(aligned).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length);
    expect(aligned[1]).toBe("Ozzy");
    expect(aligned[2]).toBe("TikTok");
    expect(aligned).not.toContain("creator@example.com");

    const padded = padHandoffAppendForLiveHeader(
      HANDOFF_SHEET_HEADER_ROW.map((name) =>
        name === "creator_name" ? "Ozzy" : name === "platform" ? "TikTok" : "",
      ),
      live,
    );
    expect(padded[2]).toBe("");
    expect(padded).not.toContain("creator@example.com");
  });

  it("duplicate leftover creator_email columns: strip both, pad both, shift letters by two", () => {
    const live = [
      "submitted_at",
      "creator_name",
      "creator_email",
      "creator_email",
      ...HANDOFF_SHEET_HEADER_ROW.slice(2),
    ];
    expect(live).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length + 2);
    expect(findHandoffSheetHeaderMismatch(live)).toBeNull();

    let emailHits = 0;
    const row = live.map((name) => {
      if (name === "creator_name") return "Ozzy";
      if (name === "creator_email") {
        emailHits += 1;
        return emailHits === 1 ? "one@example.com" : "two@example.com";
      }
      if (name === "platform") return "TikTok";
      return "";
    });
    const aligned = alignHandoffSheetRow(row, live);
    expect(aligned).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length);
    expect(aligned[2]).toBe("TikTok");
    expect(aligned).not.toContain("one@example.com");
    expect(aligned).not.toContain("two@example.com");

    const padded = padHandoffAppendForLiveHeader(
      HANDOFF_SHEET_HEADER_ROW.map((name) =>
        name === "creator_name" ? "Ozzy" : name === "platform" ? "TikTok" : "",
      ),
      live,
    );
    expect(padded).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length + 2);
    expect(padded[2]).toBe("");
    expect(padded[3]).toBe("");
    expect(padded[4]).toBe("TikTok");
    expect(liveHandoffColumnLetter("platform", live)).toBe("E");
    expect(liveHandoffColumnLetter("handed_off", live)).toBe("R");
  });

  it("treats CREATOR_EMAIL / Creator_Email as the dropped column", () => {
    for (const heading of ["CREATOR_EMAIL", "Creator_Email", " creator_email "]) {
      const live = [
        "submitted_at",
        "creator_name",
        heading,
        ...HANDOFF_SHEET_HEADER_ROW.slice(2),
      ];
      expect(findHandoffSheetHeaderMismatch(live)).toBeNull();
      const padded = padHandoffAppendForLiveHeader(
        HANDOFF_SHEET_HEADER_ROW.map((name) =>
          name === "platform" ? "TikTok" : "",
        ),
        live,
      );
      expect(padded[2]).toBe("");
      expect(padded[3]).toBe("TikTok");
      expect(alignHandoffSheetRow(["", "Ozzy", "PII@x.com", "TikTok"], live)[2]).toBe(
        "TikTok",
      );
    }
  });

  it("write path pads a blank email cell for leftover, duplicate, and mixed-case headings", async () => {
    const live = [
      "submitted_at",
      "creator_name",
      "Creator_Email",
      "CREATOR_EMAIL",
      ...HANDOFF_SHEET_HEADER_ROW.slice(2),
    ];
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.token", expires_in: 3599 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ values: [live] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ updates: { updatedRange: "Scheduled!A7:R7" } }),
      });

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);
    expect(result.ok).toBe(true);

    const [, appendInit] = appendCall();
    const body = JSON.parse(String(appendInit.body)) as { values: unknown[][] };
    const row = body.values[0] as string[];
    expect(row).toHaveLength(HANDOFF_SHEET_HEADER_ROW.length + 2);
    expect(row[2]).toBe("");
    expect(row[3]).toBe("");
    expect(row[4]).toBe("Instagram, TikTok");
    expect(row).not.toContain("creator@example.com");
  });

  it("NEVER writes a non-empty value into any staff/editor-owned column", async () => {
    // The pinned regression for the owner's two hardest rules: `notes` is a
    // human's work in progress, `sound_url` is the editors', `status`/
    // `post_link` are staff's own. Ripple must never touch any of them.
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);

    const [, appendInit] = appendCall();
    const body = JSON.parse(String(appendInit.body)) as { values: unknown[][] };
    const row = body.values[0] as string[];
    expect(RIPPLE_NEVER_WRITE_COLUMNS).toEqual([
      "submitted_at",
      "sound_url",
      "status",
      "post_link",
      "notes",
    ]);
    for (const name of RIPPLE_NEVER_WRITE_COLUMNS) {
      expect(row[HANDOFF_SHEET_HEADER_ROW.indexOf(name)]).toBe("");
    }
  });

  it("mints a video link, never a raw signed S3 URL", async () => {
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);

    const [, appendInit] = appendCall();
    const body = JSON.parse(String(appendInit.body)) as { values: unknown[][] };
    const url = (body.values[0] as string[])[HANDOFF_SHEET_HEADER_ROW.indexOf("video_url")];
    expect(url).toMatch(/^https:\/\//);
    // Not the storage path, not a query string carrying a signature/credential.
    expect(url).not.toContain("u1/cut.mp4");
    expect(url).not.toContain("X-Amz-Signature");
    expect(url).not.toContain("Signature=");
  });

  it("leaves video_url blank for a DRAFT-shaped post with no video", async () => {
    db.scheduledPost.findUnique.mockResolvedValue({ ...POST_ROW, video: null });
    stubHappyGoogle();
    await writeScheduledPostToHandoffSheet("post-1", NOW);

    const [, appendInit] = appendCall();
    const body = JSON.parse(String(appendInit.body)) as { values: unknown[][] };
    const url = (body.values[0] as string[])[HANDOFF_SHEET_HEADER_ROW.indexOf("video_url")];
    expect(url).toBe("");
  });

  it("sends RAW, not USER_ENTERED — a caption starting with `=` is not a formula", async () => {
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

  it("refuses SCHEMA_MISMATCH when the live header no longer matches", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "ya29.token" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          values: [["submitted_at", "Creator Name", "creator_email"]],
        }),
      });

    const result = await writeScheduledPostToHandoffSheet("post-1", NOW);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("SCHEMA_MISMATCH");
    expect(result.error).toContain("column B");
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

// ─── THE ROW'S IDENTITY — the one thing three sweeps agree on ──────────────

/**
 * ⛳ boosted-rail-08 / -09, boosted-writeback-01 / -02.
 *
 * THE INVARIANT: THE KEY THE WRITE SIDE HASHES IS THE KEY THE READ SIDE
 * REBUILDS, for every instant `POST /api/posts` accepts. It was not, in two
 * independent ways, and both stranded a charged boosted post forever — the
 * recovery sweep marked the real row SUPERSEDED and appended a duplicate, and
 * the write-back counted the post `missingFromSheet` on every tick, so it was
 * never published, never minted, never emailed, and (past its slot) frozen.
 *
 *   SECONDS  `scheduledAt` is stored unrounded; the sheet holds `HH:MM`.
 *   DST      America/New_York's fall-back hour occurs TWICE, so 05:30Z and
 *            06:30Z on 2026-11-01 both render `01:30`.
 *
 * The fix is two halves and this block pins both: the key is truncated to the
 * MINUTE on both sides (seconds), and the row carries `slot_utc` — an exact
 * UTC instant Ripple writes and only Ripple reads (DST).
 */
function identityRow(
  postId: string,
  at: Date,
  opts: { legacy?: boolean; slotCell?: string } = {},
): string[] {
  const { postDate, postTimeEt } = utcToEtCells(at);
  const values: Record<string, string> = {
    post_id: postId,
    post_date: postDate,
    post_time_et: postTimeEt,
    slot_utc: opts.legacy ? "" : (opts.slotCell ?? at.toISOString()),
  };
  return HANDOFF_SHEET_HEADER_ROW.map((name) => values[name] ?? "");
}

/** The key a sweep rebuilds from a row it read back out of the sheet. */
function keyOfRow(row: readonly string[]): string | null {
  const id = readHandoffRowIdentity(row);
  return id ? handoffSheetRowKey(id.postId, id.scheduledAt) : null;
}

describe("handoffSheetRowKey — minute-granular, because the sheet is", () => {
  const whole = new Date("2026-09-05T19:55:00.000Z");

  it("collapses seconds and milliseconds onto the minute the sheet shows", () => {
    expect(handoffSheetRowKey("p", new Date("2026-09-05T19:55:15.762Z"))).toBe(
      handoffSheetRowKey("p", whole),
    );
    expect(handoffSheetRowKey("p", new Date("2026-09-05T19:55:59.999Z"))).toBe(
      handoffSheetRowKey("p", whole),
    );
  });

  it("still separates two DIFFERENT minutes, and two different posts", () => {
    expect(handoffSheetRowKey("p", new Date("2026-09-05T19:56:00.000Z"))).not.toBe(
      handoffSheetRowKey("p", whole),
    );
    expect(handoffSheetRowKey("q", whole)).not.toBe(handoffSheetRowKey("p", whole));
  });

  it("takes a Date and its own ISO string as the same instant", () => {
    expect(handoffSheetRowKey("p", whole)).toBe(
      handoffSheetRowKey("p", whole.toISOString()),
    );
  });

  it("never throws on an unparseable value — a bad cell matches nothing", () => {
    expect(() => handoffSheetRowKey("p", "not a date")).not.toThrow();
    expect(handoffSheetRowKey("p", "not a date")).not.toBe(
      handoffSheetRowKey("p", whole),
    );
  });
});

describe("readHandoffRowIdentity — the round trip that stranded boosted posts", () => {
  it("a slot with SECONDS round-trips through its own row", () => {
    const at = new Date("2026-09-05T19:55:15.762Z");
    expect(keyOfRow(identityRow("post-1", at))).toBe(handoffSheetRowKey("post-1", at));
  });

  it("BOTH 01:30s on a fall-back date round-trip, and they are two identities", () => {
    const edt = new Date("2026-11-01T05:30:00.000Z");
    const est = new Date("2026-11-01T06:30:00.000Z");
    // The cells staff read are identical — that is exactly why AD exists.
    expect(utcToEtCells(edt)).toEqual(utcToEtCells(est));
    expect(keyOfRow(identityRow("post-1", edt))).toBe(handoffSheetRowKey("post-1", edt));
    expect(keyOfRow(identityRow("post-1", est))).toBe(handoffSheetRowKey("post-1", est));
    expect(keyOfRow(identityRow("post-1", edt))).not.toBe(
      keyOfRow(identityRow("post-1", est)),
    );
  });

  it("a LEGACY row (no slot_utc) still matches — including one with seconds", () => {
    // Every row already in the owner's sheet. The minute truncation is what
    // makes these keep working, so the fix rescues them rather than orphaning
    // the exact population it was written for.
    const at = new Date("2026-09-05T19:55:15.762Z");
    expect(keyOfRow(identityRow("post-1", at, { legacy: true }))).toBe(
      handoffSheetRowKey("post-1", at),
    );
  });

  it("REFUSES a row whose slot cell is present but not an instant", () => {
    // Not a legacy row — a corrupted one. Falling back to the ET cells would
    // answer with a different moment than the cell claims, which is how a
    // settle lands on the wrong slot.
    expect(readHandoffRowIdentity(identityRow("post-1", new Date(), { slotCell: "soon" })))
      .toBeNull();
  });

  it("REFUSES a row with no post_id at all — the header and blank spacers", () => {
    expect(readHandoffRowIdentity([...HANDOFF_SHEET_HEADER_ROW])).toBeNull();
    expect(readHandoffRowIdentity([])).toBeNull();
  });

  it("trims both the id and the slot cell — a staff space is not a new row", () => {
    const at = new Date("2026-09-05T19:55:00.000Z");
    const row = identityRow(" post-1 ", at, { slotCell: `  ${at.toISOString()}  ` });
    expect(keyOfRow(row)).toBe(handoffSheetRowKey("post-1", at));
  });
});

describe("uniqueSortedHandoffTargets", () => {
  it("dedupes and sorts deterministically", () => {
    const targets = uniqueSortedHandoffTargets([
      { connectedAccount: { platform: "TIKTOK", username: "b" } },
      { connectedAccount: { platform: "TIKTOK", username: "b" } }, // dup
      { connectedAccount: { platform: "INSTAGRAM", username: "a" } },
    ]);
    expect(targets).toEqual([
      { platform: "INSTAGRAM", username: "a" },
      { platform: "TIKTOK", username: "b" },
    ]);
  });
});

// ─── ET <-> UTC, both directions, both sides of a DST boundary ─────────────

describe("utcToEtCells / etCellsToUtc — real IANA conversion, not fixed-offset arithmetic", () => {
  it("writes EDT (UTC-4) in summer", () => {
    // 2026-08-02T09:00:00Z -> 2026-08-02 05:00 America/New_York (EDT).
    expect(utcToEtCells(new Date("2026-08-02T09:00:00.000Z"))).toEqual({
      postDate: "2026-08-02",
      postTimeEt: "05:00",
    });
  });

  it("writes EST (UTC-5) in winter — a fixed offset would be wrong here", () => {
    // 2026-01-15T09:00:00Z -> 2026-01-15 04:00 America/New_York (EST).
    expect(utcToEtCells(new Date("2026-01-15T09:00:00.000Z"))).toEqual({
      postDate: "2026-01-15",
      postTimeEt: "04:00",
    });
  });

  it("round-trips exactly across the SPRING-FORWARD boundary (2026-03-08, US)", () => {
    // Just before the transition (still EST, UTC-5) and just after (now EDT,
    // UTC-4) — the offset used must be the one CORRECT for that instant.
    const before = new Date("2026-03-08T06:59:00.000Z"); // 01:59 EST
    const after = new Date("2026-03-08T07:00:00.000Z"); // 03:00 EDT (02:00 doesn't exist)
    const beforeCells = utcToEtCells(before);
    const afterCells = utcToEtCells(after);
    expect(beforeCells).toEqual({ postDate: "2026-03-08", postTimeEt: "01:59" });
    expect(afterCells).toEqual({ postDate: "2026-03-08", postTimeEt: "03:00" });
    expect(etCellsToUtc(beforeCells.postDate, beforeCells.postTimeEt)).toEqual(before);
    expect(etCellsToUtc(afterCells.postDate, afterCells.postTimeEt)).toEqual(after);
  });

  it("refuses the SPRING-FORWARD GAP — 02:30 does not exist on 2026-03-08", () => {
    expect(etCellsToUtc("2026-03-08", "02:30")).toBeNull();
  });

  it("round-trips exactly across the FALL-BACK boundary (2026-11-01, US)", () => {
    const before = new Date("2026-11-01T05:59:00.000Z"); // 01:59 EDT
    const after = new Date("2026-11-01T07:00:00.000Z"); // 02:00 EST
    const beforeCells = utcToEtCells(before);
    const afterCells = utcToEtCells(after);
    expect(etCellsToUtc(beforeCells.postDate, beforeCells.postTimeEt)).toEqual(before);
    expect(etCellsToUtc(afterCells.postDate, afterCells.postTimeEt)).toEqual(after);
  });

  it("resolves the FALL-BACK OVERLAP (01:30 occurs twice) to the EARLIER (EDT) instant", () => {
    // 01:30 America/New_York occurs at both 2026-11-01T05:30Z (EDT) and
    // 2026-11-01T06:30Z (EST). The shared two-pass rail picks the earlier.
    const resolved = etCellsToUtc("2026-11-01", "01:30");
    expect(resolved).toEqual(new Date("2026-11-01T05:30:00.000Z"));
  });

  it("refuses malformed cells rather than guessing", () => {
    expect(etCellsToUtc("08/02/2026", "05:00")).toBeNull();
    expect(etCellsToUtc("2026-08-02", "5:00")).toBeNull();
    expect(etCellsToUtc("2026-08-02", "25:00")).toBeNull();
    expect(etCellsToUtc("not a date", "05:00")).toBeNull();
  });
});


describe("non-legacy transport never reaches Google", () => {
  it.each(["SWELLO", "UNKNOWN", undefined])("refuses %s before token mint or append", async (publishTransport) => {
    configure(FULL_ENV);
    db.scheduledPost.findUnique.mockResolvedValue({ ...POST_ROW, publishTransport });
    expect(await writeScheduledPostToHandoffSheet("post-1", NOW)).toMatchObject({ ok: false, kind: "POST_UNAVAILABLE" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
  it("requires a durable Sheet marker before any external mutation", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findUnique.mockResolvedValue({ ...POST_ROW, publishHandoff: null });
    expect(await writeScheduledPostToHandoffSheet("post-1", NOW)).toMatchObject({ ok: false, kind: "POST_UNAVAILABLE" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
