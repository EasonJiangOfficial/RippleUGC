/**
 * lib/sheets/handoff-writer.ts — WRITE ONE SCHEDULED POST INTO THE STAFF SHEET.
 *
 * Owner spec Q4 ("sheet replaces autoposting for pro and max plan") + Q9 ("one
 * shared internal sheet, staff-only"). This is the delivery half of the
 * destination seam: `lib/scheduling/destination.ts` decides that a post is
 * handed off, `lib/scheduling/enqueue.ts` persists the durable marker, and this
 * module puts the row in front of the humans who will publish it.
 *
 * ═══ WHAT THIS DELIBERATELY DOES NOT DO ════════════════════════════════════
 * It does NOT write `publishHandoff`. The marker is persisted by the caller,
 * BEFORE this function is reached, and stays persisted whether this succeeds or
 * fails. That ordering is the whole safety argument: an un-written but
 * sweep-excluded row fails to publish (recoverable — a human posts it late),
 * whereas an unmarked row publishes itself with no staff intent (irreversible).
 * Anything that reverses the order re-opens the failure this unit exists to
 * close. This function only flips `SHEET_PENDING → SHEET_WRITTEN` on success.
 *
 * ═══ Q9's TENANCY RULE, ENFORCED IN THE COLUMN CHOICE ══════════════════════
 * "Because it is one file with no per-tenant boundary, the Sheet is an INTERNAL
 * fulfilment queue, not a customer deliverable. Never link a customer to it,
 * and never put another customer's data in a row a customer could be shown."
 * So the row carries an OWNER COLUMN (email) — staff need to know whose post it
 * is — and no customer is ever given the sheet URL. Nothing here generates a
 * customer-facing link.
 *
 * PRISMA/FETCH-ONLY — see `handoff-config.ts`'s header.
 */
import { prisma } from "@/lib/prisma";
import {
  getHandoffSheetConfig,
  HANDOFF_SHEET_ENV_VARS,
  type HandoffSheetConfig,
} from "./handoff-config";
import {
  appendHandoffSheetRow,
  getHandoffAccessToken,
  getHandoffSheetValues,
  updateHandoffSheetRange,
  type SheetsFailureKind,
  type SheetsResult,
} from "./client";

/**
 * The column order staff see. Fixed and exported so a test can pin it: the
 * sheet is a human artefact with a header row someone typed once, and silently
 * reordering the payload would shift every value under the wrong heading.
 */
export const HANDOFF_SHEET_COLUMNS = [
  "Post ID",
  "Owner email",
  "Scheduled for (UTC)",
  "Platforms",
  "Caption",
  "Hashtags",
  "First comment",
  "Video file",
  "Video storage path",
  "Handed off at (UTC)",
] as const;

/**
 * The two columns that IDENTIFY a row, by index into {@link HANDOFF_SHEET_COLUMNS}.
 * Derived from the array rather than written as `0` / `2` so re-ordering the
 * columns cannot silently re-point the recovery sweep's identity check at the
 * owner-email column.
 */
const POST_ID_COLUMN = HANDOFF_SHEET_COLUMNS.indexOf("Post ID");
const SCHEDULED_AT_COLUMN = HANDOFF_SHEET_COLUMNS.indexOf("Scheduled for (UTC)");
const HANDED_OFF_AT_COLUMN = HANDOFF_SHEET_COLUMNS.indexOf("Handed off at (UTC)");

/**
 * ═══ THE COLUMNS *STAFF* FILL IN — the return leg of the handoff ════════════
 *
 * `HANDOFF_SHEET_COLUMNS` above is everything RIPPLE writes (A–J). These two
 * are everything a STAFF MEMBER writes (K–L), and they exist because
 * `SHEET_WRITTEN` never meant "published": without a way for a human to say
 * "posted", a post that genuinely went out stayed SCHEDULED forever, its
 * PostTargets stayed SCHEDULED, and it got no analytics and no earnings.
 *
 * ⛔ THEY ARE APPENDED, NEVER INSERTED, AND THAT IS NOT A STYLE CHOICE.
 * Columns A and C are the recovery sweep's identity key
 * ({@link handoffSheetRowKey}), and the identity range is computed as a LETTER
 * RANGE from their indices. Inserting a column anywhere before J shifts every
 * later value under the wrong heading AND silently re-points the identity read
 * at the owner-email column — the sweep would then believe every row was
 * already written and stop placing stranded posts.
 *
 * Ripple NEVER writes these two cells: `appendScheduledPostRow` sends exactly
 * `HANDOFF_SHEET_COLUMNS.length` values, so an appended row ends at J and
 * Sheets leaves K/L untouched (its trailing-empty omission means a fresh row
 * comes back SHORT, which is why every reader here indexes defensively).
 */
export const HANDOFF_SHEET_STAFF_COLUMNS = [
  /**
   * The signal. Non-blank = "a human published this post". Everything else the
   * write-back does is downstream of this one cell being filled.
   */
  "Posted at (UTC)",
  /**
   * OPTIONAL. The permalink(s) of the published post, whitespace/comma
   * separated when the post went to more than one account. Without it the post
   * is still marked published, but Ripple holds no platform post id for it —
   * see `lib/sheets/handoff-writeback.ts` for exactly what analytics can and
   * cannot then do.
   */
  "Post URLs",
] as const;

/**
 * ═══ THE RETRACTION COLUMN — RIPPLE-OWNED, WRITTEN AFTER THE FACT ═══════════
 *
 * A–J is what Ripple writes when it APPENDS a row; K–L is what staff write
 * back. This one (M) is the only cell Ripple ever writes into a row that
 * already exists, and it exists because a row can stop being true: a post
 * rescheduled from Friday to Saturday left its Friday row sitting in the queue,
 * blank "Posted at", reading the old time — so staff published it on Friday AND
 * again on Saturday. Blank means "this row is live". Non-blank means "do not
 * publish this row", with the reason typed in full.
 *
 * ⛔ LAST, AFTER THE STAFF COLUMNS, AND THAT IS NOT A STYLE CHOICE — the same
 * rule as K/L one block up. A sheet that predates this column comes back with
 * ten or twelve cells and every reader here indexes with `?? ""`, so widening
 * the header is additive; INSERTING it anywhere earlier would shift "Posted at"
 * under a different heading and silently re-point the identity read.
 */
export const HANDOFF_SHEET_STATUS_COLUMNS = ["Ripple status"] as const;

/**
 * The COMPLETE header row the owner types once, in order. Derived from the
 * three arrays rather than written out a fourth time, so the header can never
 * drift from what the writer sends or from what the write-back reads.
 */
export const HANDOFF_SHEET_HEADER_ROW = [
  ...HANDOFF_SHEET_COLUMNS,
  ...HANDOFF_SHEET_STAFF_COLUMNS,
  ...HANDOFF_SHEET_STATUS_COLUMNS,
] as const;

/** The prefix a retracted row's status cell carries. Pinned so a test can read it. */
export const HANDOFF_ROW_SUPERSEDED = "SUPERSEDED";

/**
 * The prefix for the OTHER reason a row stops being true: the post left the
 * schedule entirely — cancelled, deleted, sent back for approval, or stripped of
 * its video. `SUPERSEDED` says "publish the newer row instead"; this one says
 * "there is no newer row, do not publish this at all".
 *
 * Both are non-blank, so column M's contract ("blank = live") is unchanged and a
 * staff member who only reads the first word still gets the right answer.
 */
export const HANDOFF_ROW_RETRACTED = "RETRACTED";

const POSTED_AT_COLUMN =
  HANDOFF_SHEET_COLUMNS.length +
  HANDOFF_SHEET_STAFF_COLUMNS.indexOf("Posted at (UTC)");
const POST_URLS_COLUMN =
  HANDOFF_SHEET_COLUMNS.length +
  HANDOFF_SHEET_STAFF_COLUMNS.indexOf("Post URLs");
const RIPPLE_STATUS_COLUMN =
  HANDOFF_SHEET_COLUMNS.length + HANDOFF_SHEET_STAFF_COLUMNS.length;

export type HandoffFailureKind =
  /** Required environment variables are absent or blank. See `missing`. */
  | "NOT_CONFIGURED"
  /** The post row vanished, or has nothing to hand off. */
  | "POST_UNAVAILABLE"
  /**
   * Prisma threw — the database was unreachable mid-handoff. A KIND rather than
   * an escaped exception because the docblock on `appendScheduledPostRow`
   * promises it never throws, and every caller's error handling
   * (`ExternalSheetHandoffError` → customer warning + operator alert) branches
   * on the RESULT. An exception here skipped both.
   */
  | "DB_UNAVAILABLE"
  /**
   * A STAFF MEMBER HAS ALREADY PUBLISHED THIS POST, and the caller is asking for
   * a row at a slot that is not the one they answered. Refused, never appended —
   * see the guard in {@link appendScheduledPostRow}.
   */
  | "ALREADY_PUBLISHED"
  | SheetsFailureKind;

export type HandoffResult =
  | {
      readonly ok: true;
      readonly updatedRange: string;
      /**
       * TRUE when the row was ALREADY in the sheet and nothing was appended —
       * a re-handoff at the same slot, or a retry of one whose response was
       * lost. `updatedRange` is then "" because Google was not asked to write.
       */
      readonly alreadyPresent?: boolean;
    }
  | {
      readonly ok: false;
      readonly kind: HandoffFailureKind;
      readonly error: string;
      /** Present only for NOT_CONFIGURED. */
      readonly missing?: readonly string[];
    };

/**
 * THE IDENTITY OF A HANDOFF ROW, as the recovery sweep understands it.
 *
 * `postId` alone is NOT enough. A post that is RESCHEDULED after it was already
 * handed off is deliberately re-marked `SHEET_PENDING` and re-appended, because
 * staff must see the corrected go-live time — so "this post id already appears
 * in the sheet" would make the sweep declare a stale row confirmed and leave
 * staff working from the OLD time. Keying on (post id, scheduled-for) makes the
 * question the sweep actually needs to answer — "is the row I was trying to
 * write already there?" — exactly answerable.
 *
 * `\u0000` as the separator because it cannot occur in a cuid or an ISO
 * timestamp, so no pair of distinct rows can collide onto one key.
 */
export function handoffSheetRowKey(
  postId: string,
  scheduledAt: Date | string,
): string {
  const iso = scheduledAt instanceof Date ? scheduledAt.toISOString() : scheduledAt;
  return `${postId}\u0000${iso}`;
}

/**
 * A1 range covering the two identity columns, derived from the column list.
 * Unbounded rows (`A:C`) on purpose — the sweep needs every row that exists,
 * and Sheets omits trailing empties rather than padding to a fixed height.
 */
export function handoffSheetIdentityRange(tab: string): string {
  return `${tab}!${columnLetter(POST_ID_COLUMN)}:${columnLetter(SCHEDULED_AT_COLUMN)}`;
}

/**
 * A1 letter for a 0-based column index. Only ever called with the indices of
 * the pinned header, which is 13 columns wide — single-letter territory — so
 * anything past Z is a programming error rather than a case to support, and
 * saying so is better than emitting a silently wrong `[` range.
 */
function columnLetter(index: number): string {
  if (index < 0 || index > 25) {
    throw new Error(
      `handoff sheet column index ${index} is outside A–Z; the pinned header ` +
        `is ${HANDOFF_SHEET_HEADER_ROW.length} columns wide, so this means a ` +
        `column was added without widening this helper.`,
    );
  }
  return String.fromCharCode(65 + index);
}

/**
 * A1 range covering EVERY column, Ripple's and staff's alike — what the
 * write-back sweep reads.
 *
 * Wider than {@link handoffSheetIdentityRange} because the return leg needs
 * four columns that the identity read does not: the two identity columns
 * (which row is this?), "Handed off at (UTC)" (which of two rows for the same
 * key is the CURRENT one — a reschedule deliberately appends a second row), and
 * the two staff columns. Reading `A:L` in one call rather than three disjoint
 * ranges keeps the sweep at exactly ONE `values:get` per tick.
 */
export function handoffSheetWritebackRange(tab: string): string {
  return `${tab}!${columnLetter(0)}:${columnLetter(
    HANDOFF_SHEET_HEADER_ROW.length - 1,
  )}`;
}

/**
 * THE ONE PLACE a sheet row's identity cells are read. Both readers below go
 * through it, because they drifted once and the drift was a duplicate post:
 * the identity read took columns A and C RAW while the write-back read TRIMMED
 * them, so a leading space a human typed into A survived into the key, could
 * never equal `handoffSheetRowKey(post.id, post.scheduledAt)`, and the row was
 * judged "never appended" and appended a SECOND time.
 *
 * Returns null for any row that cannot be one of ours — which skips the header
 * someone typed once for free, and skips a blank spacer row.
 */
function readRowIdentity(
  row: readonly string[],
): { postId: string; scheduledAt: string } | null {
  // Sheets omits TRAILING empty cells, so a row staff have not touched comes
  // back short. Every access is `?? ""`.
  const postId = (row[POST_ID_COLUMN] ?? "").trim();
  const scheduledAt = (row[SCHEDULED_AT_COLUMN] ?? "").trim();
  if (postId.length === 0 || scheduledAt.length === 0) return null;
  return { postId, scheduledAt };
}

/**
 * Read back the identity of EVERY row already in the staff sheet.
 *
 * Used by the recovery sweep (`lib/sheets/handoff-recovery.ts`), which reads
 * ONCE for a whole batch. The delivery path needs the same answer but also
 * needs the stale rows, so it goes through {@link fetchHandoffSheetRows}.
 */
export async function fetchHandoffSheetRowKeys(
  config: HandoffSheetConfig,
  accessToken: string,
): Promise<SheetsResult<Set<string>>> {
  const read = await getHandoffSheetValues(
    config,
    accessToken,
    handoffSheetIdentityRange(config.tab),
  );
  if (!read.ok) return read;

  const keys = new Set<string>();
  for (const row of read.value) {
    const identity = readRowIdentity(row);
    if (identity) {
      keys.add(handoffSheetRowKey(identity.postId, identity.scheduledAt));
    }
  }
  return { ok: true, value: keys };
}

/**
 * ONE row of the sheet as the WRITE-BACK sweep sees it: the identity, the
 * handoff stamp that breaks ties between duplicates, and the two staff cells.
 * Every field is the RAW cell text — parsing/validating "Posted at" is
 * `lib/sheets/handoff-writeback.ts`'s job, because a value it refuses has to be
 * reportable verbatim in the alert.
 */
export interface HandoffSheetStaffRow {
  /** `handoffSheetRowKey(postId, scheduledFor)` — the same key the sweep uses. */
  readonly key: string;
  /** Column A, trimmed. Needed to find a post's OTHER (now stale) rows. */
  readonly postId: string;
  /** Column C, trimmed — the slot this row tells staff to publish at. */
  readonly scheduledAt: string;
  /** Column J, raw. "" when Sheets omitted it (trailing-empty). */
  readonly handedOffAt: string;
  /** Column K, raw. "" = staff have NOT said this went out. */
  readonly postedAt: string;
  /** Column L, raw. "" = no permalink supplied. */
  readonly postUrls: string;
  /** Column M, raw. "" = this row is LIVE; anything else = do not publish it. */
  readonly rippleStatus: string;
  /** 1-based sheet row number, for the alert an operator has to go and look at. */
  readonly rowNumber: number;
}

/**
 * Read EVERY row of the staff sheet and index it by identity key, keeping ONE
 * winner per key.
 *
 * ═══ WHY THERE CAN BE MORE THAN ONE ROW PER KEY, AND WHICH ONE WINS ════════
 * A RESCHEDULE deliberately appends a SECOND row with the corrected time — but
 * that row carries a DIFFERENT "Scheduled for", so it is a different key and
 * never collides here. What genuinely collides is our own retry: a
 * `values:append` whose response was lost is retried by the recovery sweep, and
 * although that sweep reads first specifically to avoid it, a Google-side
 * commit racing the read can still leave two identical rows.
 *
 * Those duplicates describe ONE post, which a human can publish only ONCE. So:
 *
 *   1. Rows whose "Posted at" is filled BEAT rows where it is blank — a staff
 *      member typed into one of the duplicates and it does not matter which.
 *   2. Among equals, the greatest "Handed off at" wins (the row staff were most
 *      recently shown), ties broken by the later sheet position.
 *
 * The alternative — refusing to act while duplicates disagree — was rejected:
 * it turns our own append retry into a permanently stuck post, and the
 * "disagreement" is between two copies of the same row, not two facts.
 *
 * The header row someone typed once is skipped for free: "Post ID"/"Scheduled
 * for (UTC)" produce a key no ScheduledPost can match.
 */
export async function fetchHandoffSheetStaffRows(
  config: HandoffSheetConfig,
  accessToken: string,
): Promise<SheetsResult<Map<string, HandoffSheetStaffRow>>> {
  const rows = await fetchHandoffSheetRows(config, accessToken);
  if (!rows.ok) return rows;

  const byKey = new Map<string, HandoffSheetStaffRow>();
  for (const candidate of rows.value) {
    const held = byKey.get(candidate.key);
    if (!held || beatsHeldStaffRow(candidate, held)) {
      byKey.set(candidate.key, candidate);
    }
  }
  return { ok: true, value: byKey };
}

/**
 * EVERY row of the staff sheet, in sheet order, with nothing collapsed.
 *
 * The un-collapsed twin of {@link fetchHandoffSheetStaffRows}. The write-back
 * wants one winner per key; the DELIVERY path wants the opposite — every row
 * this post ever got, because the ones at a slot the post no longer has are the
 * rows it has to retract before appending a new one.
 */
export async function fetchHandoffSheetRows(
  config: HandoffSheetConfig,
  accessToken: string,
): Promise<SheetsResult<HandoffSheetStaffRow[]>> {
  const read = await getHandoffSheetValues(
    config,
    accessToken,
    handoffSheetWritebackRange(config.tab),
  );
  if (!read.ok) return read;

  const rows: HandoffSheetStaffRow[] = [];
  read.value.forEach((row, index) => {
    const identity = readRowIdentity(row);
    if (!identity) return;
    rows.push({
      key: handoffSheetRowKey(identity.postId, identity.scheduledAt),
      postId: identity.postId,
      scheduledAt: identity.scheduledAt,
      handedOffAt: (row[HANDED_OFF_AT_COLUMN] ?? "").trim(),
      postedAt: (row[POSTED_AT_COLUMN] ?? "").trim(),
      postUrls: (row[POST_URLS_COLUMN] ?? "").trim(),
      rippleStatus: (row[RIPPLE_STATUS_COLUMN] ?? "").trim(),
      // The read starts at row 1 of the tab (unbounded `A:M`), so the sheet's
      // own row number is the index + 1 — including the header at row 1.
      rowNumber: index + 1,
    });
  });
  return { ok: true, value: rows };
}

/** The duplicate tie-break in {@link fetchHandoffSheetStaffRows}, written once. */
function beatsHeldStaffRow(
  candidate: HandoffSheetStaffRow,
  held: HandoffSheetStaffRow,
): boolean {
  const candidateSpoke = candidate.postedAt.length > 0;
  const heldSpoke = held.postedAt.length > 0;
  if (candidateSpoke !== heldSpoke) return candidateSpoke;
  // Both filled or both blank: freshest handoff, then later sheet position.
  if (candidate.handedOffAt !== held.handedOffAt) {
    return candidate.handedOffAt > held.handedOffAt;
  }
  return candidate.rowNumber >= held.rowNumber;
}

/**
 * Flip `SHEET_PENDING → SHEET_WRITTEN` for a row whose Sheet append is CONFIRMED.
 *
 * Written down ONCE and shared by the delivery path and the recovery sweep,
 * because the narrowing is load-bearing in both: the CAS on `SHEET_PENDING`
 * stops a concurrent retry double-stamping, and stops either path resurrecting
 * a row an operator has since taken back out of the handoff state by hand.
 *
 * Returns the number of rows claimed — `0` means someone else got there first
 * (or the row left the handoff state), which is never an error.
 */
export async function confirmHandoffSheetRow(
  postId: string,
  now: Date,
): Promise<number> {
  const claimed = await prisma.scheduledPost.updateMany({
    where: { id: postId, publishHandoff: "SHEET_PENDING" },
    data: { publishHandoff: "SHEET_WRITTEN", publishHandoffAt: now },
  });
  return claimed.count;
}

/**
 * Append one post to the staff sheet and, on success, stamp
 * `publishHandoff = SHEET_WRITTEN` + `publishHandoffAt`.
 *
 * NEVER THROWS. Returns a structured result so the caller can react to a
 * missing configuration (an operator must set four variables) differently from
 * a Google outage (retry), and can decide the user-facing consequence. The
 * caller is `lib/scheduling/enqueue.ts`, which turns every non-ok result into a
 * loud `ExternalSheetHandoffError`.
 */
export async function writeScheduledPostToHandoffSheet(
  postId: string,
  now: Date = new Date(),
): Promise<HandoffResult> {
  // Config first, BEFORE any DB read or provider call: the overwhelmingly
  // common failure in every environment that exists today is "the spreadsheets
  // credential was never provisioned" (spec Q4), and that answer must be
  // instant, free, and name the exact variables.
  const config = getHandoffSheetConfig();
  if (!config.configured) {
    return {
      ok: false,
      kind: "NOT_CONFIGURED",
      missing: config.missing,
      error:
        `The staff handoff Sheet is not configured on this service: ` +
        `${config.missing.join(", ")} ${config.missing.length === 1 ? "is" : "are"} ` +
        `missing or blank. Post ${postId} was NOT handed off and will NOT ` +
        `auto-publish — it is marked SHEET_PENDING and excluded from every ` +
        `recovery sweep. Set ${HANDOFF_SHEET_ENV_VARS.join(" / ")} and re-run ` +
        `the handoff. (Google Sheets access is new to this repo — there is no ` +
        `spreadsheets scope or service account provisioned yet; see spec Q4.)`,
    };
  }
  return appendScheduledPostRow({ postId, config: config.value, now });
}

/**
 * The delivery half of {@link writeScheduledPostToHandoffSheet}, with the
 * configuration already resolved and (optionally) a token the caller already
 * minted.
 *
 * Split out for the recovery sweep, which processes a BATCH: it mints ONE
 * access token and reads the sheet ONCE, then reuses both across every pending
 * row. The step order — post read, THEN token, THEN append — is preserved
 * exactly, because a vanished post must cost zero Google calls.
 */
export async function appendScheduledPostRow(args: {
  postId: string;
  config: HandoffSheetConfig;
  now: Date;
  /** A token the caller already minted. One is minted here when absent. */
  accessToken?: string;
  /**
   * EVERY row already in the sheet, if the caller has just read them for a
   * batch. Absent means "read them here" — never "assume the sheet is empty".
   */
  rows?: readonly HandoffSheetStaffRow[];
}): Promise<HandoffResult> {
  const { postId, config, now } = args;

  let post: Awaited<ReturnType<typeof readPostForHandoff>>;
  try {
    post = await readPostForHandoff(postId);
  } catch (err) {
    return dbUnavailable(postId, "reading the post to hand off", err);
  }
  if (!post) {
    return {
      ok: false,
      kind: "POST_UNAVAILABLE",
      error: `Scheduled post ${postId} no longer exists — nothing to hand off.`,
    };
  }

  let accessToken = args.accessToken;
  if (!accessToken) {
    const token = await getHandoffAccessToken(config);
    if (!token.ok) return token;
    accessToken = token.value;
  }

  // ═══ LOOK BEFORE YOU WRITE — FOR EVERY CALLER, NOT JUST THE SWEEP ═════════
  // This used to append unconditionally, on the argument that "nothing can have
  // been written yet". That is true of a FIRST handoff and false of every
  // RE-handoff: a PATCH that only changes the platforms re-runs the whole
  // handoff at the SAME instant, so the sheet got a second row carrying the
  // identical (Post ID, Scheduled for) pair and staff published the video
  // twice — invisibly, because the write-back collapses duplicates to one
  // winner per key. `values:append` has no append-if-absent, so reading is the
  // only way to make the question answerable.
  //
  // A FAILED read is "we do not know", never "not present" — the latter is
  // exactly the assumption that appends the duplicate.
  //
  // A batch caller that has just read the sheet passes `rows` and pays for one
  // read, not one per row. ponytail: `lib/sheets/handoff-recovery.ts` does read
  // first but reads the NARROW identity range, so it cannot pass them yet and
  // pays the extra `values:get` per stranded row — switch its
  // `fetchHandoffSheetRowKeys` call to `fetchHandoffSheetRows` and hand the
  // result straight through if that ever costs anything.
  const existing = args.rows
    ? { ok: true as const, value: args.rows }
    : await fetchHandoffSheetRows(config, accessToken);
  if (!existing.ok) return existing;

  const key = handoffSheetRowKey(post.id, post.scheduledAt);
  if (existing.value.some((row) => row.key === key)) {
    // The row IS there; only the marker (or an earlier response) was lost.
    // Correcting the marker is the entire remedy — appending here is what puts
    // the same post in front of staff twice. Same remedy the recovery sweep
    // applies at `lib/sheets/handoff-recovery.ts`.
    try {
      await confirmHandoffSheetRow(postId, now);
    } catch (err) {
      return dbUnavailable(postId, "confirming a row already in the Sheet", err);
    }
    return { ok: true, updatedRange: "", alreadyPresent: true };
  }

  // ═══ A HUMAN HAS ALREADY PUBLISHED THIS VIDEO — NEVER ASK THEM AGAIN ══════
  // The window needs no concurrency and no exotic timing: staff publish the T0
  // row and fill "Posted at"; the write-back runs on a 60s tick, so for up to a
  // minute the database still reads SCHEDULED / SHEET_WRITTEN. A creator
  // dragging the post to T1 inside that minute reached here, and the retract
  // below CORRECTLY skipped the answered row (their answer is the only record
  // that the post went out) — and then this function appended a second live row
  // anyway. Staff hold a fresh instruction to publish the same video again.
  //
  // The answered row is right here in `existing.value`; it was simply never
  // consulted. Refusing is the only safe answer: a second instruction in front
  // of a human is not undoable, and the caller can still tell the creator the
  // truth. The post stays SHEET_PENDING, so the recovery sweep re-reads the
  // Sheet each tick and refuses again — surfacing as SHEET_HANDOFF_PENDING_STALE
  // for a human to reconcile, which is exactly what that alert is for.
  //
  // Rows at the LIVE key are already handled above (`alreadyPresent`), so this
  // only ever fires for a slot staff are not being asked about. `rippleStatus`
  // is deliberately NOT part of the test: a row someone published DESPITE a
  // retraction is still a published video.
  const answered = existing.value.find(
    (row) => row.postId === post.id && row.key !== key && row.postedAt.length > 0,
  );
  if (answered) {
    return {
      ok: false,
      kind: "ALREADY_PUBLISHED",
      error:
        `Post ${postId} was ALREADY PUBLISHED by staff — sheet row ` +
        `${answered.rowNumber} carries "Posted at (UTC)" = ${answered.postedAt} ` +
        `for the ${answered.scheduledAt} slot. Nothing was appended: a second ` +
        `live row would have the same video published twice. Reconcile row ` +
        `${answered.rowNumber} by hand; the post is not re-schedulable.`,
    };
  }

  // ═══ RETRACT THE ROWS THIS POST NO LONGER HAS ════════════════════════════
  // A reschedule appends a row for the NEW slot; without this the OLD row sat
  // in the queue reading the old time, blank "Posted at", and staff published
  // both. Anything staff have already answered is left exactly as it is — the
  // marker would be a lie, and their answer is the only record that the post
  // went out.
  const retracted = await retractLiveRows({
    config,
    accessToken,
    postId: post.id,
    exceptKey: key,
    rows: existing.value,
    note:
      `${HANDOFF_ROW_SUPERSEDED} ${now.toISOString()} — do NOT publish this ` +
      `row; this post moved to ${post.scheduledAt.toISOString()}.`,
  });
  // Fail CLOSED: a stale row we could not retract plus a new row we did append
  // is the double-post this whole function exists to prevent. The post stays
  // SHEET_PENDING and the recovery sweep retries — every step here is
  // idempotent on a second pass.
  if (!retracted.ok) return retracted;

  // `platform (@username)` per target, deduped and sorted — staff need to know
  // WHICH account, not just which network, because a creator can hold several
  // accounts on one platform.
  const platforms = [
    ...new Set(
      post.targets.map(
        (t) => `${t.connectedAccount.platform} (@${t.connectedAccount.username})`,
      ),
    ),
  ]
    .sort()
    .join(", ");

  const appended = await appendHandoffSheetRow(config, accessToken, [
    post.id,
    post.user?.email ?? "",
    post.scheduledAt.toISOString(),
    platforms,
    post.description,
    post.hashtags ?? "",
    post.firstComment ?? "",
    post.video?.filename ?? "",
    post.video?.storagePath ?? "",
    now.toISOString(),
  ]);
  if (!appended.ok) return appended;

  // Confirmed written. See `confirmHandoffSheetRow` for why the CAS narrows to
  // SHEET_PENDING.
  try {
    await confirmHandoffSheetRow(postId, now);
  } catch (err) {
    // The ROW IS IN THE SHEET and only the marker is behind, so the honest
    // answer is a failure the caller can warn and alert on — the row stays
    // SHEET_PENDING and the recovery sweep confirms it on the next tick
    // WITHOUT re-appending, because of the identity read above.
    return dbUnavailable(postId, "confirming the appended row", err);
  }

  return { ok: true, updatedRange: appended.value.updatedRange };
}

/** The post read, split out so its result type can be named in a try/catch. */
function readPostForHandoff(postId: string) {
  return prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      id: true,
      description: true,
      hashtags: true,
      firstComment: true,
      scheduledAt: true,
      user: { select: { email: true } },
      video: { select: { filename: true, storagePath: true } },
      targets: {
        select: {
          connectedAccount: { select: { platform: true, username: true } },
        },
      },
    },
  });
}

/** Every Prisma failure in this module, worded the same way. */
function dbUnavailable(
  postId: string,
  during: string,
  err: unknown,
): HandoffResult {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return {
    ok: false,
    kind: "DB_UNAVAILABLE",
    error:
      `The database was unreachable while ${during} for post ${postId} ` +
      `(${message}). The row stays SHEET_PENDING and the recovery sweep will ` +
      `place or confirm it on the next tick.`,
  };
}

/**
 * Mark every LIVE row this post has, so staff stop seeing an instruction that is
 * no longer true.
 *
 * Writes the Ripple-owned status column (M) and nothing else — never K or L,
 * which the write-back reads. Rows a staff member has already answered, and
 * rows already retracted, are left untouched: their answer is the only record
 * that the post went out, and overwriting it would be a lie.
 *
 * `exceptKey` is the row the caller is keeping — the slot it is about to append,
 * or absent when the post is leaving the schedule altogether.
 */
async function retractLiveRows(args: {
  config: HandoffSheetConfig;
  accessToken: string;
  postId: string;
  rows: readonly HandoffSheetStaffRow[];
  note: string;
  exceptKey?: string;
}): Promise<SheetsResult<number>> {
  const { config, accessToken, postId, rows, note, exceptKey } = args;
  const column = columnLetter(RIPPLE_STATUS_COLUMN);
  let marked = 0;

  for (const row of rows) {
    if (row.postId !== postId || row.key === exceptKey) continue;
    if (row.rippleStatus.length > 0 || row.postedAt.length > 0) continue;

    const written = await updateHandoffSheetRange(
      config,
      accessToken,
      `${config.tab}!${column}${row.rowNumber}`,
      [[note]],
    );
    if (!written.ok) return written;
    marked += 1;
  }
  return { ok: true, value: marked };
}

/** What {@link retractHandoffSheetRowsForPost} answers. */
export type HandoffRetractionResult =
  | {
      readonly ok: true;
      /** How many LIVE rows were marked. `0` is a legitimate answer. */
      readonly retracted: number;
    }
  | {
      readonly ok: false;
      readonly kind: HandoffFailureKind;
      readonly error: string;
      /** Present only for NOT_CONFIGURED. */
      readonly missing?: readonly string[];
    };

/**
 * ═══ THE KILL SWITCH FOR THE HUMAN RAIL ════════════════════════════════════
 *
 * The machine rail has TWO independent locks on a post that must not go out —
 * the `publishHandoff` marker and a null `publishJobId` — and
 * `lib/sheets/handoff-recovery.ts` even refuses to PLACE a cancelled
 * `SHEET_PENDING` row. `SHEET_WRITTEN` had no analog at all: every exit path of
 * a handed-off post (cancel, hard delete, re-hold for approval, video detach)
 * left its Sheet row LIVE with a blank `rippleStatus`, so a human published a
 * post the creator had withdrawn — to their real audience, irreversibly. The
 * write-back at `lib/sheets/handoff-writeback.ts` already calls that outcome
 * "a real incident", but only detects it after the fact.
 *
 * This is the before-the-fact half, and it is the SAME write
 * {@link retractLiveRows} already performed for a reschedule — it simply had no
 * entry point that a route could call.
 *
 * ⛔ NEVER REPORT SUCCESS FOR A RETRACTION THAT DID NOT HAPPEN. Every failure
 * comes back as a kind the caller must react to (alert, and refuse the
 * irreversible half of the exit); an `ok: true` here means Google acknowledged
 * every write. NOT_CONFIGURED is a FAILURE, not a shrug: a `SHEET_WRITTEN` row
 * only exists because the Sheet WAS configured when it was appended, so an
 * unconfigured service holding one means the row is stranded and live.
 */
export async function retractHandoffSheetRowsForPost(
  postId: string,
  reason: string,
  now: Date = new Date(),
): Promise<HandoffRetractionResult> {
  const config = getHandoffSheetConfig();
  if (!config.configured) {
    return {
      ok: false,
      kind: "NOT_CONFIGURED",
      missing: config.missing,
      error:
        `The staff handoff Sheet is not configured on this service ` +
        `(${config.missing.join(", ")} missing or blank), so post ${postId}'s ` +
        `row could NOT be retracted. If a row exists it is still LIVE and staff ` +
        `may publish it. Set ${HANDOFF_SHEET_ENV_VARS.join(" / ")} and retry.`,
    };
  }

  const token = await getHandoffAccessToken(config.value);
  if (!token.ok) return token;

  // A failed read is "we do not know", never "there is no row" — the same rule
  // the append path states. Not knowing must never look like a retraction.
  const rows = await fetchHandoffSheetRows(config.value, token.value);
  if (!rows.ok) return rows;

  const marked = await retractLiveRows({
    config: config.value,
    accessToken: token.value,
    postId,
    rows: rows.value,
    note: `${HANDOFF_ROW_RETRACTED} ${now.toISOString()} — do NOT publish this row; ${reason}`,
  });
  if (!marked.ok) return marked;
  return { ok: true, retracted: marked.value };
}
