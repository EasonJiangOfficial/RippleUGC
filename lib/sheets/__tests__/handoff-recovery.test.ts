/**
 * lib/sheets/__tests__/handoff-recovery.test.ts
 *
 * ⚠️ NO LIVE GOOGLE CALL IS MADE ANYWHERE IN THIS FILE. `fetch` is stubbed for
 * every test (the same shape the neighbouring handoff-writer suite uses), and
 * the "nothing pending" tests assert it is never even reached.
 *
 * ═══ WHAT THIS FILE IS FOR (defect D1) ═════════════════════════════════════
 * `handOffToExternalSheet` marks a row `SHEET_PENDING` BEFORE it writes the
 * Sheet — correctly, because the reverse order risks a post a human AND the
 * worker both publish. But a row left in that state was owned by NOTHING: every
 * recovery sweep filters `publishHandoff: null`, the worker refuses it outright,
 * and spec Q10 forbids telling the creator a human is involved. The post simply
 * never went out.
 *
 * Two properties matter here and they pull against each other, which is why the
 * tests are written as pairs:
 *
 *   1. RECOVERY — a stranded row must eventually reach the Sheet.
 *   2. NO DUPLICATES — a failed `values:append` is NOT proof that nothing was
 *      appended, so the retry must be able to tell "Google never saw it" from
 *      "Google took it and we lost the answer". Getting this wrong puts the same
 *      video in front of staff twice, and a human posts it twice.
 *
 * 2026-08-14: remapped onto the owner's 17-column staff sheet. The identity read
 * is now I:N (post_date, post_time_et, status, post_link, notes, post_id) — six
 * columns, not three — because the owner's sheet has no single UTC "scheduled
 * for" cell; it is reconstructed from `post_date` + `post_time_et` (ET).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  scheduledPost: {
    findMany: vi.fn(),
    count: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

/**
 * Typed with an explicit parameter (not `vi.fn(async () => {})`) so the recorded
 * calls can be read back — an argument-less mock signature makes
 * `mock.calls[0][0]` a type error, and casting through `unknown` to work around
 * that is how an assertion stops checking anything.
 */
type AlertInput = Record<string, unknown>;
const alerts = vi.hoisted(() => ({
  record: vi.fn(async (_input: Record<string, unknown>) => {}),
  resolve: vi.fn(async (_input: Record<string, unknown>) => {}),
  suppress: vi.fn(async () => ({ suppress: false, setFingerprint: "fp" })),
}));
/** Every alert filed this tick, newest last. */
const recorded = (): AlertInput[] => alerts.record.mock.calls.map((c) => c[0]);
/** Every incident closed this tick. */
const resolved = (): AlertInput[] => alerts.resolve.mock.calls.map((c) => c[0]);
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: alerts.record,
  resolveAlert: alerts.resolve,
}));
vi.mock("@/lib/alerts/unchanged-set-suppression", () => ({
  shouldSuppressUnchangedSetAlert: alerts.suppress,
}));

import {
  recoverPendingSheetHandoffs,
  HANDOFF_PENDING_GRACE_MS,
} from "../handoff-recovery";
import {
  handoffSheetRowKey,
  handoffSheetWritebackRange,
  HANDOFF_SHEET_HEADER_ROW,
  utcToEtCells,
} from "../handoff-writer";
import { HANDOFF_SHEET_ENV_VARS } from "../handoff-config";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const FULL_ENV = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  HANDOFF_SHEET_REFRESH_TOKEN: "refresh-token",
  HANDOFF_SHEET_ID: "sheet-id",
} as const;

const NOW = new Date("2026-08-01T12:00:00.000Z").getTime();
const SLOT = new Date("2026-08-01T14:00:00.000Z");

const PENDING_ROW = { id: "post-1", scheduledAt: SLOT };

const POST_ROW = {
  publishTransport: null,
  publishHandoff: "SHEET_PENDING",
  id: "post-1",
  description: "a caption",
  hashtags: null,
  scheduledAt: SLOT,
  user: { email: "creator@example.com", name: "Ozzy" },
  video: { id: "video-1", filename: "cut.mp4", storagePath: "u1/cut.mp4" },
  targets: [{ connectedAccount: { platform: "TIKTOK", username: "tt" } }],
};

/** Full-sheet header. Identity now reads A:R so leftover/duplicate creator_email cannot shift post_id. */
const IDENTITY_HEADER = [...HANDOFF_SHEET_HEADER_ROW];

/** One full row for the A:R identity read. */
function identityRow(postId: string, scheduledAt: Date | string): string[] {
  return fullRow(postId, scheduledAt);
}

/** A full A:R row, in {@link HANDOFF_SHEET_HEADER_ROW} order. */
function fullRow(postId: string, scheduledAt: Date | string): string[] {
  const at = scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt);
  const { postDate, postTimeEt } = utcToEtCells(at);
  const values: Record<string, string> = {
    submitted_at: "",
    creator_name: "Ozzy",
    creator_email: "creator@example.com",
    platform: "TikTok",
    account_handle: "@tt",
    video_url: "https://www.rippleugc.com/api/posts/handoff-video/tok",
    caption: "a caption",
    sound_url: "",
    post_date: postDate,
    post_time_et: postTimeEt,
    status: "",
    post_link: "",
    notes: "",
    post_id: postId,
    hashtags: "",
    ripple_status: "",
    handed_off: "2026-08-01T10:00:00.000Z",
  };
  return HANDOFF_SHEET_HEADER_ROW.map((name) => values[name] ?? "");
}

let fetchMock: ReturnType<typeof vi.fn>;
const ORIGINAL_ENV = { ...process.env };

function configure(env: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

/** Google's token response. */
function stubToken(): void {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ access_token: "ya29.token" }),
  });
}

/**
 * A `values:get` answer.
 *
 * ⚠️ TWO of these are queued wherever the sweep goes on to APPEND. The sweep's
 * own read answers "which rows are already there" over the NARROW identity
 * range; `appendScheduledPostRow` then re-reads for itself over the WIDE range,
 * because it is shared with the delivery path. See the identity read in
 * `../handoff-writer.ts`.
 */
function stubRead(rows: string[][]): void {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ values: rows }),
  });
}

function stubAppendOk(): void {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ updates: { updatedRange: "Scheduled!A9:Q9" } }),
  });
}

/** A `values:update` answer — the writer retracting a superseded row. */
function stubUpdateOk(): void {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ updatedRange: "Scheduled!P2" }),
  });
}

/** Which HTTP verbs went out, in order — the cheapest way to assert "no append". */
function calls(): { url: string; method: string }[] {
  return fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: String((init as RequestInit | undefined)?.method ?? "GET"),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const name of HANDOFF_SHEET_ENV_VARS) delete process.env[name];
  delete process.env.HANDOFF_SHEET_TAB;
  process.env.NEXTAUTH_SECRET = "test-secret";
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  db.scheduledPost.findMany.mockResolvedValue([]);
  db.scheduledPost.count.mockResolvedValue(0);
  db.scheduledPost.findUnique.mockResolvedValue(POST_ROW);
  db.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  alerts.suppress.mockResolvedValue({ suppress: false, setFingerprint: "fp" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

describe("recoverPendingSheetHandoffs — the empty world (every environment today)", () => {
  it("makes NO Google call and touches nothing when nothing is SHEET_PENDING", async () => {
    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result).toEqual({
      scanned: 0,
      confirmedAlreadyWritten: 0,
      reWritten: 0,
      stillPending: 0,
      appendErrors: 0,
      blocked: null,
      placedIds: [],
    });
    // The whole point of scanning FIRST: this sweep runs every 60s forever and
    // must cost one indexed query when there is nothing to do.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("closes BOTH incidents so a later recurrence reopens fresh", async () => {
    await recoverPendingSheetHandoffs(NOW);
    const codes = resolved().map((a) => a.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
        ALERT_CODES.SHEET_HANDOFF_SWEEP_BLOCKED,
      ]),
    );
    expect(alerts.record).not.toHaveBeenCalled();
  });

  it("selects on the marker AND a grace window — never a handoff still in flight", async () => {
    // ⛔ THE DOUBLE-APPEND GUARD. A handoff is SHEET_PENDING for the whole
    // window between the marker write and Google's answer (up to two 8s calls).
    // A sweep that grabbed such a row would race the request that owns it, and
    // the identity read cannot save it — the in-flight append may not have
    // reached Google yet when the sweep reads.
    await recoverPendingSheetHandoffs(NOW);

    const where = db.scheduledPost.findMany.mock.calls[0][0].where;
    expect(where.publishHandoff).toBe("SHEET_PENDING");
    expect(where.updatedAt.lte).toEqual(new Date(NOW - HANDOFF_PENDING_GRACE_MS));
    // Comfortably above the client's 8s-per-call ceiling.
    expect(HANDOFF_PENDING_GRACE_MS).toBeGreaterThan(60_000);
  });
});

describe("recoverPendingSheetHandoffs — IDEMPOTENCY (the reason this is a sweep)", () => {
  beforeEach(() => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([PENDING_ROW]);
  });

  it("does NOT append when the earlier write actually landed — it only fixes the marker", async () => {
    // ⚠️ THE TEST THIS WHOLE MODULE EXISTS FOR. A `values:append` that timed out
    // at our 8s ceiling is INDISTINGUISHABLE from one Google never saw. Retrying
    // blind puts the same video in the staff queue twice and a human posts it
    // twice. So the sweep looks first.
    stubToken();
    stubRead([IDENTITY_HEADER, identityRow("post-1", SLOT)]);

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.confirmedAlreadyWritten).toBe(1);
    expect(result.reWritten).toBe(0);
    expect(result.placedIds).toEqual(["post-1"]);

    // Token + read, and NOTHING else. No append anywhere.
    expect(calls().map((c) => c.method)).toEqual(["POST", "GET"]);
    expect(calls().some((c) => c.url.includes(":append"))).toBe(false);

    // The marker was corrected, under the SHEET_PENDING CAS.
    expect(db.scheduledPost.updateMany).toHaveBeenCalledWith({
      where: { id: "post-1", publishHandoff: "SHEET_PENDING", publishTransport: null },
      data: { publishHandoff: "SHEET_WRITTEN", publishHandoffAt: new Date(NOW) },
    });
  });

  it("DOES append when the row is genuinely absent from the sheet", async () => {
    stubToken();
    stubRead([IDENTITY_HEADER]);
    stubRead([[...HANDOFF_SHEET_HEADER_ROW]]);
    stubAppendOk();

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.reWritten).toBe(1);
    expect(result.confirmedAlreadyWritten).toBe(0);
    const append = calls().find((c) => c.url.includes(":append"));
    expect(append?.method).toBe("POST");
    // RAW is inherited from the shared writer — a caption beginning with `=`
    // must not become a formula in a document staff open every day.
    expect(append?.url).toContain("valueInputOption=RAW");
  });

  it("keys identity on (post_id, scheduled-for) — a RESCHEDULED row is re-appended", async () => {
    // A post rescheduled after it was handed off is deliberately re-marked
    // SHEET_PENDING so staff see the corrected time. If the sweep keyed on the
    // post id alone it would see the OLD row, declare the handoff confirmed, and
    // leave staff publishing at the wrong time — a silent regression that only
    // shows up as a mistimed post.
    const oldSlot = new Date("2026-07-30T09:00:00.000Z");
    stubToken();
    stubRead([IDENTITY_HEADER, identityRow("post-1", oldSlot)]);
    // The writer's own read sees the OLD row too — and retracts it, so staff
    // stop seeing an instruction for a slot this post no longer has.
    stubRead([[...HANDOFF_SHEET_HEADER_ROW], fullRow("post-1", oldSlot)]);
    // THE ROW-SHIFT GUARD (2026-09-06): since a retraction can now DELETE a
    // row, every positional write re-reads its ONE row first and refuses if it
    // is no longer the row it decided about. The sweep therefore reads row 2
    // again, on its own, before marking it SUPERSEDED. See
    // `refreshHandoffSheetRow` in ../handoff-writer.ts.
    stubRead([fullRow("post-1", oldSlot)]);
    stubUpdateOk();
    stubAppendOk();

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.reWritten).toBe(1);
    expect(result.confirmedAlreadyWritten).toBe(0);
    expect(handoffSheetRowKey("post-1", SLOT)).not.toBe(
      handoffSheetRowKey("post-1", oldSlot),
    );
  });

  it("reads the identity columns only, unformatted, from the configured tab", async () => {
    // UNFORMATTED_VALUE is load-bearing: the default render option applies the
    // sheet's display formatting, which would rewrite text cells into whatever
    // a staff member last picked for that column's display format.
    configure({ ...FULL_ENV, HANDOFF_SHEET_TAB: "Fulfilment" });
    stubToken();
    stubRead([]);
    stubRead([]);
    stubAppendOk();

    await recoverPendingSheetHandoffs(NOW);

    const read = calls()[1];
    expect(read.method).toBe("GET");
    expect(read.url).toContain(encodeURIComponent(handoffSheetWritebackRange("Fulfilment")));
    expect(read.url).toContain("valueRenderOption=UNFORMATTED_VALUE");
    expect(handoffSheetWritebackRange("Fulfilment")).toBe("Fulfilment!A:AF");
  });

  it("NEVER appends when the sheet could not be READ — an unreadable sheet is not an empty one", async () => {
    // Treating a failed read as "not present" is precisely the assumption that
    // duplicates a row. The sweep must give up instead.
    stubToken();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: "backend error" } }),
    });
    db.scheduledPost.count.mockResolvedValue(1);

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.blocked?.kind).toBe("TRANSIENT");
    expect(result.reWritten).toBe(0);
    expect(calls().some((c) => c.url.includes(":append"))).toBe(false);
  });

  it("mints ONE token and does ONE BATCH read for a whole batch", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      { id: "post-1", scheduledAt: SLOT },
      { id: "post-2", scheduledAt: SLOT },
    ]);
    db.scheduledPost.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      ...POST_ROW,
      id: where.id,
    }));
    stubToken();
    stubRead([]);
    stubRead([]);
    stubAppendOk();
    stubRead([]);
    stubAppendOk();

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.reWritten).toBe(2);
    const methods = calls();
    // ONE token for the whole batch, still — that is the expensive one.
    expect(methods.filter((c) => c.url.includes("oauth2")).length).toBe(1);
    // ONE read serves the batch's own identity check. The extra GETs are the
    // shared writer re-reading before each append, which is what stops a
    // re-handoff putting the same post in front of staff twice; pass the rows
    // through to `appendScheduledPostRow` to drop them.
    expect(methods.filter((c) => c.method === "GET").length).toBe(3);
    expect(methods.filter((c) => c.url.includes(":append")).length).toBe(2);
  });
});

describe("recoverPendingSheetHandoffs — ALERTING (owner decision D6)", () => {
  it("CRITICAL-alerts an unconfigured service and names the missing variables", async () => {
    // D6: "Stale-Sheet-row alerting ships AT THE SAME TIME, not after." An unset
    // variable can never clear on its own and no retry helps — and every tick
    // that passes is another creator's post not going out.
    db.scheduledPost.findMany.mockResolvedValue([PENDING_ROW]);

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.blocked?.kind).toBe("NOT_CONFIGURED");
    expect(fetchMock).not.toHaveBeenCalled();

    const blocked = recorded().find(
      (a) => a.code === ALERT_CODES.SHEET_HANDOFF_SWEEP_BLOCKED,
    );
    expect(blocked?.severity).toBe("CRITICAL");
    const context = blocked?.context as Record<string, unknown>;
    expect(context.missing).toEqual([...HANDOFF_SHEET_ENV_VARS]);
    expect(context.sampleIds).toEqual(["post-1"]);
  });

  it("CRITICAL-alerts a revoked staff refresh token", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([PENDING_ROW]);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: "invalid_grant" }),
    });

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.blocked?.kind).toBe("AUTH");
    const blocked = recorded().find(
      (a) => a.code === ALERT_CODES.SHEET_HANDOFF_SWEEP_BLOCKED,
    );
    expect(blocked?.severity).toBe("CRITICAL");
  });

  it("ALSO files the STALE alert when blocked — two facts, two humans", async () => {
    // "Fix the credentials" and "someone must publish these posts by hand" are
    // different jobs. Collapsing them into one alert loses the second.
    db.scheduledPost.findMany.mockResolvedValue([PENDING_ROW]);

    await recoverPendingSheetHandoffs(NOW);

    const codes = recorded().map((a) => a.code);
    expect(codes).toContain(ALERT_CODES.SHEET_HANDOFF_SWEEP_BLOCKED);
    expect(codes).toContain(ALERT_CODES.SHEET_HANDOFF_PENDING_STALE);
  });

  it("ERROR-alerts rows that are STILL pending after a real attempt", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([PENDING_ROW]);
    stubToken();
    stubRead([]);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: "backend error" } }),
    });
    db.scheduledPost.count.mockResolvedValue(1);

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.reWritten).toBe(0);
    expect(result.stillPending).toBe(1);
    const stale = recorded().find(
      (a) => a.code === ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
    );
    // ⛳ NOT WARN — ERROR, AND THE REASON IS THE DIGEST, NOT THE TAXONOMY
    // (2026-08-16). `runHealthAlertDigest` (lib/health/digest.ts) queries
    // `severity: "CRITICAL"` and `severity: "ERROR"` and nothing else, so a WARN
    // is not a notification at all — it is a row somebody has to go and look
    // for. This alert's own message (asserted below) says a creator was CHARGED
    // and NOT refunded and needs a hand-refund. Money moved backwards and nobody
    // was told. It does not flood: `shouldSuppressUnchangedSetAlert` already
    // collapses an unchanged set, which is what the 60s tick rate needed —
    // severity was never what kept the volume down.
    expect(stale?.severity).toBe("ERROR");
    // The alert must state the CONSEQUENCE, not just the count: the safe state
    // looks alarming (a scheduled post that will never publish itself) and an
    // operator who misreads it might "fix" it by clearing the marker.
    expect(stale?.message).toMatch(/will NOT auto-publish/i);
    // ⛳ AND THE MONEY (2026-08-13). A premium row is CHARGED at the handoff
    // seam and is deliberately NOT refunded when the append fails — the row
    // reached the rail, so `refundUnplaceableScheduledPost` leaves it alone and
    // this sweep is what delivers it. That makes THIS alert the only place a
    // human learns the credits are still held, and cancelling instead of
    // placing the post is what obliges them to give the credits back. An alert
    // that omits it turns a deliberate policy into a silent overcharge.
    expect(stale?.message).toMatch(/credit/i);
    expect(stale?.message).toMatch(/refund/i);
    expect(recorded()[0].source).toBe(ALERT_SOURCES.CRON_SHEET_HANDOFF_RECOVERY);
  });

  it("RESOLVES the stale alert once every row has been placed", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([PENDING_ROW]);
    stubToken();
    stubRead([]);
    stubRead([]);
    stubAppendOk();
    db.scheduledPost.count.mockResolvedValue(0);

    await recoverPendingSheetHandoffs(NOW);

    const codes = resolved().map((a) => a.code);
    expect(codes).toContain(ALERT_CODES.SHEET_HANDOFF_PENDING_STALE);
    const staleAlerts = recorded().filter(
      (a) => a.code === ALERT_CODES.SHEET_HANDOFF_PENDING_STALE,
    );
    expect(staleAlerts).toEqual([]);
  });

  it("honours unchanged-set suppression — a stuck row does not alert 1,440x/day", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([PENDING_ROW]);
    db.scheduledPost.count.mockResolvedValue(1);
    alerts.suppress.mockResolvedValue({ suppress: true, setFingerprint: "fp" });
    stubToken();
    stubRead([]);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: "backend error" } }),
    });

    await recoverPendingSheetHandoffs(NOW);

    expect(alerts.record).not.toHaveBeenCalled();
  });

  it("a row DELETED between the scan and the append is not reported as stranded", async () => {
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([PENDING_ROW]);
    db.scheduledPost.findUnique.mockResolvedValue(null);
    db.scheduledPost.count.mockResolvedValue(0);
    stubToken();
    stubRead([]);

    const result = await recoverPendingSheetHandoffs(NOW);

    expect(result.reWritten).toBe(0);
    expect(result.stillPending).toBe(0);
    expect(calls().some((c) => c.url.includes(":append"))).toBe(false);
    const codes = recorded().map((a) => a.code);
    expect(codes).not.toContain(ALERT_CODES.SHEET_HANDOFF_PENDING_STALE);
  });
});

describe("GUARDS THE GUARD", () => {
  it("the identity key really distinguishes the two cases it claims to", async () => {
    // Without this, a key builder that ignored its arguments would make every
    // idempotency assertion above pass vacuously.
    expect(handoffSheetRowKey("a", SLOT)).toBe(handoffSheetRowKey("a", SLOT.toISOString()));
    expect(handoffSheetRowKey("a", SLOT)).not.toBe(handoffSheetRowKey("b", SLOT));
    // MOVED 2026-09-05 — this used to assert that ONE MILLISECOND made a
    // different key. It did, and that was the defect (boosted-rail-08 /
    // boosted-writeback-01): the sheet is minute-granular, so a key that
    // resolved milliseconds could never be re-derived from the row it wrote,
    // and every post whose slot carried seconds was stranded forever. The key
    // is now truncated to the minute on BOTH sides; the rule it pins is
    // therefore a DIFFERENT MINUTE, which is the finest distinction a staff
    // member holding the sheet can act on.
    expect(handoffSheetRowKey("a", SLOT)).toBe(
      handoffSheetRowKey("a", new Date(SLOT.getTime() + 1)),
    );
    expect(handoffSheetRowKey("a", SLOT)).toBe(
      handoffSheetRowKey("a", new Date(SLOT.getTime() + 59_999)),
    );
    expect(handoffSheetRowKey("a", SLOT)).not.toBe(
      handoffSheetRowKey("a", new Date(SLOT.getTime() + 60_000)),
    );
  });

  it("a blank/short sheet row can never collide with a real post", async () => {
    // Google omits TRAILING empty cells, so a row read back can be shorter than
    // six columns. Those must not produce a key at all.
    configure(FULL_ENV);
    db.scheduledPost.findMany.mockResolvedValue([PENDING_ROW]);
    stubToken();
    stubRead([[], ["2026-08-01"], ["", "", "", "", "", ""]]);
    stubRead([[], fullRow("post-1", SLOT).slice(0, 8)]);
    stubAppendOk();

    const result = await recoverPendingSheetHandoffs(NOW);

    // None of those degenerate rows matched, so the post was (correctly) appended.
    expect(result.reWritten).toBe(1);
    expect(result.confirmedAlreadyWritten).toBe(0);
  });
});
