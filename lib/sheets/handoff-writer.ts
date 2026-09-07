import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";
/**
 * lib/sheets/handoff-writer.ts — WRITE ONE SCHEDULED POST INTO THE STAFF SHEET.
 *
 * Owner spec Q4 ("sheet replaces autoposting for pro and max plan") + Q9 ("one
 * shared internal sheet, staff-only"). This is the delivery half of the
 * destination seam: `lib/scheduling/destination.ts` decides that a post is
 * handed off, `lib/scheduling/enqueue.ts` persists the durable marker, and this
 * module puts the row in front of the humans who will publish it.
 *
 * ═══ 2026-08-14: REMAPPED ONTO THE OWNER'S EXISTING STAFF SHEET ════════════
 * The owner already runs a staff sheet with its own 13 columns and asked for
 * the code to fit THAT sheet rather than add a new tab. Four columns were
 * appended after his 13 (his own names, confirmed against the LIVE header):
 * `post_id`, `hashtags`, `ripple_status`, `handed_off`. See
 * {@link HANDOFF_SHEET_HEADER_ROW} for the full 16-column layout and the
 * per-column ownership comments beside it — READ THOSE before touching a
 * column index.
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
 * PRISMA/FETCH-ONLY — see `handoff-config.ts`'s header.
 */
import { prisma } from "@/lib/prisma";
import {
  instantToLocal,
  localMinToUtc,
  parseDateISO,
} from "@/lib/va/schedule/tz";
import { buildHandoffVideoUrl } from "./handoff-video-link";
import { buildHandoffCoverUrl } from "./handoff-cover-link";
import { hasVideoCover } from "@/lib/posts/cover";
import {
  getHandoffSheetConfig,
  HANDOFF_SHEET_ENV_VARS,
  type HandoffSheetConfig,
} from "./handoff-config";
import {
  appendHandoffSheetRow,
  deleteHandoffSheetRows,
  getHandoffAccessToken,
  getHandoffSheetValues,
  updateHandoffSheetRange,
  type SheetsFailureKind,
  type SheetsResult,
} from "./client";

/**
 * ═══ THE OWNER'S SHEET, COLUMN FOR COLUMN — THE ONE SOURCE OF TRUTH ════════
 *
 * Read against the LIVE sheet's header row (confirmed 2026-08-14), character
 * for character. `findHandoffSheetHeaderMismatch` checks a real sheet against
 * this array before any read is trusted, so a future rename/reorder on the
 * owner's side fails LOUDLY instead of silently writing a value under the
 * wrong heading.
 *
 * Every index used anywhere in this module is `HANDOFF_SHEET_HEADER_ROW.indexOf(name)`
 * — NEVER a literal — so the derivation itself is what makes a reorder safe to
 * detect rather than a comment promising it.
 *
 *   A  submitted_at    — his own human-workflow column. Ripple NEVER writes it
 *                         (see the docblock on `RIPPLE_NEVER_WRITE_COLUMNS`).
 *   B  creator_name    — Ripple writes, from `ScheduledPost.user.name`.
 *   C  platform        — Ripple writes, Title Case (e.g. "TikTok").
 *   D  account_handle  — Ripple writes, "@handle".
 *   E  video_url       — Ripple writes. NEVER a raw signed S3 URL — see
 *                         `handoff-video-link.ts`'s docblock for why, and what
 *                         is written instead.
 *   F  caption         — Ripple writes, from `ScheduledPost.description`.
 *   G  sound_url       — STAFF/EDITOR column. Ripple NEVER writes it (owner,
 *                         2026-08-14: "the editors will do this, it'll be
 *                         empty most of the time").
 *   H  post_date       — Ripple writes, ET calendar date (`YYYY-MM-DD`).
 *   I  post_time_et    — Ripple writes, ET wall clock (`HH:MM`, 24h). H and I
 *                         together are the DST-correct round-trip of
 *                         `ScheduledPost.scheduledAt` (UTC) — see
 *                         `utcToEtCells` / `etCellsToUtc`.
 *   J  status          — STAFF column, staff's own workflow label. Ripple
 *                         NEVER writes it and never reads it for logic (no
 *                         known fixed vocabulary to trust).
 *   K  post_link       — STAFF column. Ripple NEVER writes it. THE PUBLISHED
 *                         SIGNAL: non-blank means a human posted this row (see
 *                         handoff-writeback.ts), and it is also the source
 *                         `parseStaffPostUrls` extracts a platform post id
 *                         from.
 *   L  notes           — STAFF column. Ripple NEVER writes it — see
 *                         `RIPPLE_NEVER_WRITE_COLUMNS`.
 *   M  post_id         — Ripple writes, APPENDED after his 12. THE IDENTITY
 *                         KEY, alongside H/I — see `handoffSheetRowKey`.
 *   N  hashtags        — Ripple writes, APPENDED, from `ScheduledPost.hashtags`.
 *   O  ripple_status   — Ripple writes, APPENDED. Blank = this row is LIVE.
 *                         The ONLY cell Ripple ever writes into a row that
 *                         already exists (supersede, and the content-sync
 *                         conflict flag). A RETRACTION does not write it: since
 *                         2026-09-06 it DELETES the row — see
 *                         `retractLiveRows`.
 *   P  handed_off      — Ripple writes, APPENDED, UTC ISO instant this row was
 *                         appended. Used to break ties between duplicate rows
 *                         (our own retried append landing twice) — see
 *                         `beatsHeldStaffRow`.
 *
 *
 * ═══ Q-AC: THE POSTING PARAMETERS THE CREATOR ACTUALLY ANSWERED ════════════
 * Added 2026-09-01 (owner: "implament all the parameters onto the google sheet
 * along with cover iamge"). Everything below was already collected in the
 * composer for EVERY post and written to `PostTarget` unconditionally
 * (app/api/posts/route.ts), and the API rail already sends all of it
 * (`lib/providers/pfm-batch.ts`) — but the boosted rail is a HUMAN, and none of
 * it reached them. A partner posting without these is not posting the post the
 * creator composed.
 *
 * ⚠️ Q, R and S ARE FIRST ON PURPOSE. They are the three COMPLIANCE answers —
 * COPPA and TikTok's two commercial-content disclosures. Posting without them
 * is a disclosure failure, not a cosmetic difference, so they sit at the very
 * first free letters rather than at the far right of a 29-column sheet where a
 * human scrolling sideways stops reading. Everything else follows behind them.
 *
 *   Q  yt_made_for_kids   — COMPLIANCE (COPPA). "YES"/"NO", blank when the
 *                            post has no YouTube target.
 *   R  tt_your_brand      — COMPLIANCE. TikTok "Your brand" disclosure →
 *                            the "Promotional content" label.
 *   S  tt_branded_content — COMPLIANCE. TikTok "Branded content" disclosure →
 *                            the "Paid partnership" label.
 *   T  cover_url          — Ripple writes. A STABLE token link on our own
 *                            domain, never a signed S3 URL, for exactly the
 *                            reason `handoff-video-link.ts` gives for
 *                            `video_url`. BLANK MEANS "no cover — let the
 *                            platform pick its own frame", never a broken
 *                            link. See `handoff-cover-link.ts`.
 *   U  first_comment      — Ripple writes, from `ScheduledPost.firstComment`.
 *   V  yt_title           — Ripple writes, per YouTube target.
 *   W  yt_privacy         — Ripple writes (public | unlisted | private).
 *   X  yt_category_id     — Ripple writes. YouTube's numeric category id.
 *   Y  ig_trial_reel      — Ripple writes ("manual" | "performance"). Blank =
 *                            an ordinary reel, which is what every legacy row
 *                            is.
 *   Z  tt_privacy         — Ripple writes (PUBLIC_TO_EVERYONE | ... | SELF_ONLY).
 *   AA tt_allow_comment   — Ripple writes, "YES"/"NO".
 *   AB tt_allow_duet      — Ripple writes, "YES"/"NO".
 *   AC tt_allow_stitch    — Ripple writes, "YES"/"NO".
 *   AD slot_utc           — Ripple writes. THE ROW'S IDENTITY HALF, added
 *                            2026-09-05. `ScheduledPost.scheduledAt` as a UTC
 *                            ISO instant, EXACTLY as stored. H and I are the
 *                            same moment for a HUMAN to read; this is the same
 *                            moment for CODE to match on. See
 *                            {@link readHandoffRowIdentity} for why the two had to
 *                            stop being the same cell (boosted-rail-09 /
 *                            boosted-writeback-02: the America/New_York
 *                            fall-back hour occurs TWICE, so 05:30Z and 06:30Z
 *                            on 2026-11-01 both write `01:30` and the ET cells
 *                            can never tell them apart again).
 *
 * ⚠️ AD IS RIPPLE'S, AND IT IS NOT A DUPLICATE OF H/I. Staff read H/I; nothing
 * reads AD but this module. Blank AD on a row written before 2026-09-05 is
 * expected and handled — see the LEGACY ROW branch in `readHandoffRowIdentity`.
 *
 * A post with two accounts on the SAME platform gets one cell carrying both
 * answers, each prefixed with its handle — see {@link platformSettingCell}.
 * Two different answers must never collapse into one unattributable string.
 *
 * ═══ ⚠️ AN EXISTING SHEET DOES NOT GROW ITS OWN HEADER ═════════════════════
 * Adding names to the array above adds columns to the APPEND PAYLOAD, not to a
 * spreadsheet that already exists. A live sheet still carrying the old 16-cell
 * header will accept the longer row — `values:append` writes past the last
 * header cell without complaint — and the thirteen new values will land in
 * columns whose header text is EMPTY. Empty is not wrong (nothing claims those
 * cells mean something else), but it is unreadable: a partner sees thirteen
 * unlabelled columns.
 *
 * THE OPERATOR MUST, ONCE, before the next boosted handoff:
 *   type these thirteen headings into row 1, columns Q through AC of the live
 *   tab, in exactly this order and spelling:
 *
 *     Q  yt_made_for_kids     T  cover_url        W  yt_privacy
 *     R  tt_your_brand        U  first_comment    X  yt_category_id
 *     S  tt_branded_content   V  yt_title         Y  ig_trial_reel
 *     Z  tt_privacy   AA tt_allow_comment   AB tt_allow_duet   AC tt_allow_stitch
 *
 *   and ONE more, added 2026-09-05 with the identity fix:
 *
 *     AD slot_utc
 *
 *   (Shift every letter one to the right — R..AD — if the tab still carries a
 *   leftover `creator_email` column at C; `padHandoffAppendForLiveHeader`
 *   already handles the data side of that case.)
 *
 * Nothing else changes: columns A-P keep their letters, their headings and
 * their meanings, so no staff muscle memory breaks and no existing row moves.
 * `findHandoffSheetHeaderMismatch` treats a SHORT header as acceptable (see
 * its docblock), so the sheet keeps working until the operator gets to it —
 * but a MIS-typed heading fails loudly, which is the intended outcome.
 *
 * `creator_email` used to sit at C. It is gone from this array on purpose:
 * the partner does not need creator PII to post. A live sheet that still
 * has that heading is accepted: we skip the cell on read and write "" into
 * it on append, so the other columns do not shift. The owner can then
 * delete the column from the sheet without a code change.
 *
 * ⛔ `post_id`/`hashtags`/`ripple_status`/`handed_off` are APPENDED AFTER his
 * 12, never inserted — the owner's own layout is never disturbed, and it keeps
 * every existing column's letter stable for staff who already work from it.
 */
export const HANDOFF_SHEET_HEADER_ROW = [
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
  "slot_utc",
] as const;

/**
 * Columns that used to be on the staff sheet and must never come back.
 * A live header may still carry the heading; {@link alignHandoffSheetRow}
 * strips it so the rest of this module can keep using canonical indices.
 */
export const DROPPED_HANDOFF_COLUMNS = ["creator_email"] as const;

type HandoffColumnName = (typeof HANDOFF_SHEET_HEADER_ROW)[number];

const DROPPED_HANDOFF_COLUMN_SET: ReadonlySet<string> = new Set(
  DROPPED_HANDOFF_COLUMNS.map((name) => name.toLowerCase()),
);

/** Last live header a full-sheet read saw. Used to pad appends. */
let lastLiveHandoffHeader: string[] = [];

function isDroppedHandoffColumn(name: string): boolean {
  return DROPPED_HANDOFF_COLUMN_SET.has(name.trim().toLowerCase());
}

/**
 * Drop retired columns from a live row so canonical indices still land
 * on the right cells. No-op when the live header already matches
 * {@link HANDOFF_SHEET_HEADER_ROW}.
 */
export function alignHandoffSheetRow(
  row: readonly string[],
  header: readonly string[],
): string[] {
  return row.filter((_, i) => !isDroppedHandoffColumn(header[i] ?? ""));
}

/**
 * If the live sheet still has a dropped heading, insert an empty cell
 * at that index so an append does not shift platform into the email
 * column (or any later column).
 */
export function padHandoffAppendForLiveHeader(
  values: readonly (string | number)[],
  liveHeader: readonly string[],
): (string | number)[] {
  const out = [...values];
  liveHeader.forEach((name, index) => {
    if (isDroppedHandoffColumn(name)) {
      out.splice(index, 0, "");
    }
  });
  return out;
}

/**
 * 0-based index of a canonical column on the LIVE header. A leftover
 * `creator_email` (or any other dropped heading) sits in the sheet and
 * shifts every later letter, so writes must look the name up here — never
 * reuse {@link HANDOFF_SHEET_HEADER_ROW} indices as A1 letters.
 *
 * Falls back to the canonical index when the live header is empty or the
 * name is not present (short header / first append).
 */
export function liveHandoffColumnIndex(
  name: HandoffColumnName,
  liveHeader: readonly string[] = lastLiveHandoffHeader,
): number {
  const live = liveHeader.findIndex((heading) => heading.trim() === name);
  return live >= 0 ? live : HANDOFF_SHEET_HEADER_ROW.indexOf(name);
}

/** A1 letter for {@link liveHandoffColumnIndex}. */
export function liveHandoffColumnLetter(
  name: HandoffColumnName,
  liveHeader: readonly string[] = lastLiveHandoffHeader,
): string {
  return columnLetter(liveHandoffColumnIndex(name, liveHeader));
}

/**
 * Canonical-row value that belongs at a LIVE column index. Empty live
 * header → the index already is canonical (the fallback above).
 */
function valueAtLiveColumn(
  liveIndex: number,
  canonicalValues: readonly (string | number)[],
  liveHeader: readonly string[],
): string | number {
  if (liveHeader.length === 0) return canonicalValues[liveIndex] ?? "";
  const name = (liveHeader[liveIndex] ?? "").trim();
  const canonical = (HANDOFF_SHEET_HEADER_ROW as readonly string[]).indexOf(
    name,
  );
  return canonical >= 0 ? (canonicalValues[canonical] ?? "") : "";
}

/**
 * Columns Ripple must NEVER write a value into — at append time or ever after.
 * Pinned so a test can assert the append payload sends "" for every one of
 * these, always.
 *
 *   `submitted_at` — his human-workflow column (owner, 2026-08-14: pick one
 *     meaning and don't duplicate it onto `handed_off`; this module treats
 *     `handed_off` as "when Ripple appended the row" and leaves `submitted_at`
 *     entirely to staff's own workflow).
 *   `sound_url`, `status`, `notes` — staff/editor-owned, see the header map
 *     above.
 *   `post_link` — staff-owned AND the published signal the write-back reads;
 *     Ripple writing into it would be indistinguishable from a real answer.
 */
export const RIPPLE_NEVER_WRITE_COLUMNS = [
  "submitted_at",
  "sound_url",
  "status",
  "post_link",
  "notes",
] as const satisfies readonly HandoffColumnName[];

const NEVER_WRITE_SET: ReadonlySet<string> = new Set(RIPPLE_NEVER_WRITE_COLUMNS);

/** Column indices, ALL derived from {@link HANDOFF_SHEET_HEADER_ROW} by name. */
const POST_ID_COLUMN = HANDOFF_SHEET_HEADER_ROW.indexOf("post_id");
const POST_DATE_COLUMN = HANDOFF_SHEET_HEADER_ROW.indexOf("post_date");
const POST_TIME_COLUMN = HANDOFF_SHEET_HEADER_ROW.indexOf("post_time_et");
const POST_LINK_COLUMN = HANDOFF_SHEET_HEADER_ROW.indexOf("post_link");
const RIPPLE_STATUS_COLUMN = HANDOFF_SHEET_HEADER_ROW.indexOf("ripple_status");
const HANDED_OFF_COLUMN = HANDOFF_SHEET_HEADER_ROW.indexOf("handed_off");
const SLOT_UTC_COLUMN = HANDOFF_SHEET_HEADER_ROW.indexOf("slot_utc");

/** IANA zone `post_date`/`post_time_et` are written and read in. */
export const HANDOFF_SHEET_TIMEZONE = "America/New_York";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * `ScheduledPost.scheduledAt` (UTC) -> the ET wall-clock cells staff read.
 *
 * DST-correct via `lib/va/schedule/tz.ts`'s `Intl.DateTimeFormat`-offset
 * two-pass rail (rail §8b.B.11) — NOT fixed-offset arithmetic, which would be
 * silently wrong for half the year (EST is UTC-5, EDT is UTC-4).
 */
export function utcToEtCells(instant: Date): {
  postDate: string;
  postTimeEt: string;
} {
  const { cal, min } = instantToLocal(instant, HANDOFF_SHEET_TIMEZONE);
  const hour = Math.floor(min / 60);
  const minute = min % 60;
  return {
    postDate: `${cal.year}-${pad2(cal.month)}-${pad2(cal.day)}`,
    postTimeEt: `${pad2(hour)}:${pad2(minute)}`,
  };
}

const POST_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const POST_TIME_RE = /^(\d{2}):(\d{2})$/;

/**
 * The `post_date` + `post_time_et` cells -> the UTC instant they name, or
 * `null` when they are not a wall time this code will trust.
 *
 * Same DST-correct two-pass rail as {@link utcToEtCells}, run in reverse.
 * Returns `null` (never throws) for the SPRING-FORWARD GAP — a local minute
 * that does not exist in America/New_York on that date (`zonedWallTimeToUtc`
 * throws internally; this is the boundary that converts that into "cannot
 * identify this row" rather than crashing a sweep shared with three others).
 * The FALL-BACK OVERLAP (a local minute that occurs twice) is NOT ambiguous
 * here: the underlying two-pass rail resolves it to the EARLIER occurrence
 * (the pre-transition offset, EDT) — the same deterministic choice
 * `lib/va/schedule/tz.ts` documents for every other caller in this codebase.
 */
export function etCellsToUtc(postDate: string, postTimeEt: string): Date | null {
  const dateMatch = POST_DATE_RE.exec(postDate.trim());
  const timeMatch = POST_TIME_RE.exec(postTimeEt.trim());
  if (!dateMatch || !timeMatch) return null;
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (hour > 23 || minute > 59) return null;
  try {
    return localMinToUtc(
      parseDateISO(postDate.trim()),
      hour * 60 + minute,
      HANDOFF_SHEET_TIMEZONE,
    );
  } catch {
    // Nonexistent local time (DST spring-forward gap). Refuse rather than
    // silently resolve to the wrong instant.
    return null;
  }
}

/**
 * A1 label for a 0-based column index — `0 → "A"`, `25 → "Z"`, `26 → "AA"`.
 *
 * ⚠️ THIS IS BIJECTIVE BASE-26, NOT BASE-26. There is no zero digit: A1 counts
 * A..Z, AA..AZ, BA.., so the naive `index % 26` / `index / 26` pair is off by
 * one at every multiple of 26 and produces `@A` or `AA` for 26 depending on
 * which way you round. Subtracting 1 before each division is the whole
 * correction, and `__tests__/handoff-column-letter.test.ts` pins the four
 * boundaries that catch getting it wrong (Z/AA, AZ/BA).
 *
 * Was capped at Z until 2026-09-01, when the posting-parameter columns took the
 * header past 26 wide. A negative index is still a programming error and
 * throws — an A1 range built from one would silently address the wrong cells.
 */
export function columnLetter(index: number): string {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(
      `handoff sheet column index ${index} is not a non-negative integer; an ` +
        `A1 range cannot be built from it.`,
    );
  }
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * Verify a live header row against {@link HANDOFF_SHEET_HEADER_ROW} at
 * `[startColumn, startColumn + headerRow.length)`. Returns an error string
 * naming the first mismatch, or `null` if every cell present matches.
 *
 * ⚠️ A SHORT row is NOT a mismatch — the owner is expected to have his own 13
 * already, and may not have typed text into every appended header cell yet
 * (data still reads correctly by INDEX regardless). Only a cell that IS
 * present and reads something ELSE than what this code expects is a failure:
 * that is a renamed or reordered column, which is exactly what would
 * otherwise silently re-point an index at the wrong heading.
 */
export function findHandoffSheetHeaderMismatch(
  headerRow: readonly string[],
  startColumn = 0,
): string | null {
  const aligned =
    startColumn === 0 ? alignHandoffSheetRow(headerRow, headerRow) : headerRow;
  const limit = Math.min(
    aligned.length,
    HANDOFF_SHEET_HEADER_ROW.length - startColumn,
  );
  for (let i = 0; i < limit; i++) {
    const expected = HANDOFF_SHEET_HEADER_ROW[startColumn + i];
    const actual = (aligned[i] ?? "").trim();
    if (actual !== expected) {
      return (
        `column ${columnLetter(startColumn + i)} of the handoff sheet reads ` +
        `${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}. The ` +
        `sheet's columns no longer match what this code expects — refusing ` +
        `rather than risk writing into, or reading, the wrong cell.`
      );
    }
  }
  return null;
}

/**
 * ═══ THE IDENTITY OF A HANDOFF ROW, as the recovery sweep understands it ═══
 *
 * `postId` alone is NOT enough. A post that is RESCHEDULED after it was
 * already handed off is deliberately re-marked `SHEET_PENDING` and
 * re-appended, because staff must see the corrected go-live time — so "this
 * post id already appears in the sheet" would make the sweep declare a stale
 * row confirmed and leave staff working from the OLD time. Keying on
 * (post id, scheduled-for) makes the question the sweep actually needs to
 * answer — "is the row I was trying to write already there?" — exactly
 * answerable.
 *
 * `\u0000` as the separator because it cannot occur in a cuid or an ISO
 * timestamp, so no pair of distinct rows can collide onto one key.
 *
 * ═══ THE KEY IS MINUTE-GRANULAR, BECAUSE THE SHEET IS ══════════════════════
 * (2026-09-05, boosted-rail-08 / boosted-writeback-01.) `POST /api/posts`
 * accepts ANY ISO instant and stores it unrounded, so `scheduledAt` routinely
 * carries seconds and milliseconds. The sheet cannot hold them: `post_time_et`
 * is `HH:MM`. Hashing the RAW instant on the WRITE side while rebuilding it
 * from a MINUTE on the READ side made this a NON-identity for every post whose
 * slot carried a non-zero second — the recovery sweep marked the real row
 * SUPERSEDED and appended a duplicate, and the write-back counted the post
 * `missingFromSheet` on every tick forever: never published, never minted,
 * never told to the creator, and (with the boosted freeze) frozen for good.
 *
 * ⛔ SO THE TRUNCATION IS THE FIX, NOT A SHORTCUT, and it has to be on BOTH
 * sides — which is why it lives HERE, in the one function both sides call,
 * rather than in either caller. Two slots inside one minute are
 * indistinguishable to the human holding the sheet, so they are deliberately
 * ONE row identity: a reschedule from 15:37:00 to 15:37:45 correctly appends
 * nothing, because nothing a staff member could act on changed.
 */
export function handoffSheetRowKey(
  postId: string,
  scheduledAt: Date | string,
): string {
  return `${postId}\u0000${truncateToMinuteIso(scheduledAt)}`;
}

/**
 * An instant as the SHEET can express it: whole minutes, UTC ISO.
 *
 * A value that is not a parseable instant comes back unchanged rather than
 * throwing. This builds a key shared by three sweeps, and a malformed cell
 * must produce a key that simply matches nothing — never an exception that
 * aborts a batch of fifty other people's posts.
 */
function truncateToMinuteIso(at: Date | string): string {
  const ms = (at instanceof Date ? at : new Date(at)).getTime();
  if (!Number.isFinite(ms)) return at instanceof Date ? "" : at;
  return new Date(ms - ((ms % 60_000) + 60_000) % 60_000).toISOString();
}

/**
 * A1 range covering the columns {@link readHandoffRowIdentity} needs —
 * `post_date`, `post_time_et`, `post_id` and (since 2026-09-05) `slot_utc` —
 * derived as the min/max span of their indices rather than hardcoded, so a
 * header reorder shifts this automatically. Unbounded rows on purpose — the
 * sweep needs every row that exists, and Sheets omits trailing empties rather
 * than padding to a fixed height.
 *
 * ⚠️ `slot_utc` sits at the far right, so this span is now nearly the whole
 * sheet. That is honest rather than wasteful: the identity IS spread that wide,
 * and a narrower range would read cells that cannot answer the question.
 */
export function handoffSheetIdentityRange(tab: string): string {
  const indices = [
    POST_DATE_COLUMN,
    POST_TIME_COLUMN,
    POST_ID_COLUMN,
    SLOT_UTC_COLUMN,
  ];
  const start = Math.min(...indices);
  const end = Math.max(...indices);
  return `${tab}!${columnLetter(start)}:${columnLetter(end)}`;
}

/**
 * A1 range covering EVERY column — what the write-back sweep and the delivery
 * path's "look before you write" read use.
 */
export function handoffSheetWritebackRange(tab: string): string {
  return `${tab}!${columnLetter(0)}:${handoffLastColumnLetter()}`;
}

/**
 * Last A1 column letter any full-row read covers. Two extra columns past the
 * canonical header so a live sheet that still has `creator_email` — once, or
 * duplicated — does not truncate `handed_off`.
 */
function handoffLastColumnLetter(): string {
  return columnLetter(
    HANDOFF_SHEET_HEADER_ROW.length - 1 + DROPPED_HANDOFF_COLUMNS.length * 2,
  );
}

/** A1 range covering EVERY column of ONE row. See {@link refreshHandoffSheetRow}. */
function handoffSheetSingleRowRange(tab: string, rowNumber: number): string {
  return `${tab}!${columnLetter(0)}${rowNumber}:${handoffLastColumnLetter()}${rowNumber}`;
}

/**
 * THE ONE PLACE a sheet row's identity cells are read. Both readers below go
 * through it, because the identity read and the write-back read drifted once
 * before (trimmed vs raw) and the drift was a duplicate post — see the
 * pre-2026-08-14 history of this file for the incident. Rebuilds `scheduledAt`
 * from the ET cells rather than reading a single UTC cell, because the owner's
 * sheet has no such cell — see {@link etCellsToUtc}.
 *
 * Returns null for any row that cannot be one of ours — which skips the header
 * for free, skips a blank spacer row, and skips a row whose ET cells are not a
 * wall time this code will trust (including a spring-forward-gap value, which
 * should never occur for a Ripple-written cell but is refused rather than
 * risking a wrong key if it somehow does).
 */
export function readHandoffRowIdentity(
  row: readonly string[],
): { postId: string; scheduledAt: string } | null {
  const postId = (row[POST_ID_COLUMN] ?? "").trim();
  if (postId.length === 0) return null;

  // ── THE IDENTITY CELL, when the row has one ────────────────────────────
  // Written by every append since 2026-09-05. Exact, unambiguous, and — the
  // whole point — the SAME value the write side hashes, so the round trip is
  // a round trip.
  const slotUtc = (row[SLOT_UTC_COLUMN] ?? "").trim();
  if (slotUtc.length > 0) {
    const exact = new Date(slotUtc);
    if (Number.isFinite(exact.getTime())) {
      return { postId, scheduledAt: exact.toISOString() };
    }
    // A slot cell that is present but NOT an instant is a corrupted row, not a
    // legacy one. Falling through to the ET cells would silently answer with a
    // different moment than the cell claims, so refuse the row instead.
    return null;
  }

  // ── LEGACY ROW: appended before `slot_utc` existed ─────────────────────
  // The ET cells are all it has. They are minute-granular (so
  // `handoffSheetRowKey` truncates BOTH sides — see its docblock, which is
  // what makes a legacy row with seconds match again) and they FOLD the
  // America/New_York fall-back hour onto one wall minute, which no amount of
  // reading can undo. A legacy row at 01:30 on a fall-back date therefore
  // resolves to the EARLIER (EDT) instant; the LATER one no longer matches it
  // and is re-appended WITH a slot cell on the next sweep, which is how the
  // fleet heals itself rather than needing a backfill.
  const postDate = (row[POST_DATE_COLUMN] ?? "").trim();
  const postTimeEt = (row[POST_TIME_COLUMN] ?? "").trim();
  if (postDate.length === 0 || postTimeEt.length === 0) return null;
  const instant = etCellsToUtc(postDate, postTimeEt);
  if (!instant) return null;
  return { postId, scheduledAt: instant.toISOString() };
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
    handoffSheetWritebackRange(config.tab),
  );
  if (!read.ok) return read;

  const header = read.value[0] ?? [];
  lastLiveHandoffHeader = [...header];
  if (header.length > 0) {
    const mismatch = findHandoffSheetHeaderMismatch(header, 0);
    if (mismatch) return { ok: false, kind: "SCHEMA_MISMATCH", error: mismatch };
  }

  const keys = new Set<string>();
  for (const row of read.value) {
    const aligned = alignHandoffSheetRow(row, header.length > 0 ? header : row);
    const identity = readHandoffRowIdentity(aligned);
    if (identity) {
      keys.add(handoffSheetRowKey(identity.postId, identity.scheduledAt));
    }
  }
  return { ok: true, value: keys };
}

/**
 * ONE row of the sheet as the WRITE-BACK sweep sees it: the identity, the
 * append-order tiebreaker, and the staff-owned `post_link` cell.
 */
export interface HandoffSheetStaffRow {
  /** `handoffSheetRowKey(postId, scheduledFor)` — the same key the sweep uses. */
  readonly key: string;
  /** Column N (`post_id`), trimmed. */
  readonly postId: string;
  /** Reconstructed from `post_date` + `post_time_et`, UTC ISO. */
  readonly scheduledAt: string;
  /** Column Q (`handed_off`), raw. "" when Sheets omitted it (trailing-empty). */
  readonly handedOffAt: string;
  /**
   * Column L (`post_link`), raw. "" = staff have NOT said this went out.
   * Non-blank IS the published signal — see `handoff-writeback.ts`.
   */
  readonly postLink: string;
  /** Column P (`ripple_status`), raw. "" = this row is LIVE. */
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
 * that row carries a DIFFERENT `(post_date, post_time_et)`, so it is a
 * different key and never collides here. What genuinely collides is our own
 * retry: a `values:append` whose response was lost is retried by the recovery
 * sweep, and although that sweep reads first specifically to avoid it, a
 * Google-side commit racing the read can still leave two identical rows.
 *
 * Those duplicates describe ONE post, which a human can publish only ONCE. So:
 *
 *   1. Rows whose `post_link` is filled BEAT rows where it is blank — a staff
 *      member typed into one of the duplicates and it does not matter which.
 *   2. Among equals, the greatest `handed_off` wins (the row staff were most
 *      recently shown), ties broken by the later sheet position.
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

  const header = read.value[0] ?? [];
  lastLiveHandoffHeader = [...header];
  if (header.length > 0) {
    const mismatch = findHandoffSheetHeaderMismatch(header, 0);
    if (mismatch) return { ok: false, kind: "SCHEMA_MISMATCH", error: mismatch };
  }

  const rows: HandoffSheetStaffRow[] = [];
  read.value.forEach((row, index) => {
    // The read starts at row 1 of the tab (unbounded `A:R`), so the sheet's
    // own row number is the index + 1 — including the header at row 1.
    const staffRow = toStaffRow(row, header, index + 1);
    if (staffRow) rows.push(staffRow);
  });
  return { ok: true, value: rows };
}

/**
 * ONE raw sheet row -> the shape every sweep reasons about, or null when the
 * row cannot be one of ours (the header, a spacer, a corrupted identity).
 *
 * Written down ONCE and shared by the whole-sheet read above and the single-row
 * re-read below, for the same reason {@link readHandoffRowIdentity} is shared:
 * two decoders of the same bytes drifted once before and the drift was a
 * duplicate post.
 */
function toStaffRow(
  row: readonly string[],
  header: readonly string[],
  rowNumber: number,
): HandoffSheetStaffRow | null {
  const aligned = alignHandoffSheetRow(row, header.length > 0 ? header : row);
  const identity = readHandoffRowIdentity(aligned);
  if (!identity) return null;
  return {
    key: handoffSheetRowKey(identity.postId, identity.scheduledAt),
    postId: identity.postId,
    scheduledAt: identity.scheduledAt,
    handedOffAt: (aligned[HANDED_OFF_COLUMN] ?? "").trim(),
    postLink: (aligned[POST_LINK_COLUMN] ?? "").trim(),
    rippleStatus: (aligned[RIPPLE_STATUS_COLUMN] ?? "").trim(),
    rowNumber,
  };
}

/**
 * ═══ THE ROW-SHIFT GUARD — READ THIS BEFORE ADDING A POSITIONAL WRITE ══════
 *
 * Every writer in this module addresses a cell by SHEET POSITION
 * (`${tab}!${column}${row.rowNumber}`) using a `rowNumber` it read earlier.
 * That was safe for as long as nothing could REMOVE a row: an append only ever
 * added rows BELOW, so a number read a second ago still pointed at the same
 * row. `deleteHandoffSheetRows` (2026-09-06) ends that. A delete landing
 * between another operation's read and its write shifts every row beneath it
 * UP by one, and that operation's write then lands on the WRONG ROW — marking
 * or settling a DIFFERENT creator's post, with no error anywhere.
 *
 * The fix is the identity the C1 fix already added: {@link handoffSheetRowKey}.
 * Position is a hint; the key is the truth. So immediately before any
 * positional write or delete, the row is re-read and the caller checks that it
 * is still the row it decided about — same key, and the same values in the two
 * cells every caller branches on (`post_link`, `ripple_status`). A mismatch is
 * refused, never written through.
 *
 * ⚠️ THE HELPER LIVES HERE, NOT IN EACH WRITER, deliberately: both writers need
 * IDENTICAL semantics, the decode they need (`alignHandoffSheetRow` ->
 * `readHandoffRowIdentity` -> `handoffSheetRowKey`) already lives in this file,
 * and a per-writer copy is exactly the drift that produced the earlier
 * duplicate-post incident. One helper, one rule, one place to fix it.
 *
 * `null` means the row at that position is no longer one of ours AT ALL — it
 * was deleted, or something else now sits there.
 */
async function refreshHandoffSheetRow(
  config: HandoffSheetConfig,
  accessToken: string,
  rowNumber: number,
): Promise<SheetsResult<HandoffSheetStaffRow | null>> {
  const read = await getHandoffSheetValues(
    config,
    accessToken,
    handoffSheetSingleRowRange(config.tab, rowNumber),
  );
  if (!read.ok) return read;
  return {
    ok: true,
    value: toStaffRow(read.value[0] ?? [], lastLiveHandoffHeader, rowNumber),
  };
}

/**
 * True iff the row at `row.rowNumber` is STILL the row the caller decided
 * about. See {@link refreshHandoffSheetRow} for why this exists at all.
 *
 * Compares `postLink` and `rippleStatus` as well as the key, because those are
 * the two cells every caller branches on: a staff member pasting a `post_link`
 * between our read and our write is a different row-state even though the key
 * is unchanged, and acting on the stale reading would delete the only evidence
 * their post went out.
 *
 * ponytail: the residual window is this read -> the following write, one HTTP
 * call wide. Sheets has no conditional write and no transaction, so it cannot
 * be closed, only narrowed; closing it would need an app-side lock over the
 * whole sheet, which is not worth it while the only row-removing caller is a
 * post delete.
 */
async function handoffRowUnchanged(
  config: HandoffSheetConfig,
  accessToken: string,
  row: HandoffSheetStaffRow,
): Promise<SheetsResult<boolean>> {
  const fresh = await refreshHandoffSheetRow(config, accessToken, row.rowNumber);
  if (!fresh.ok) return fresh;
  const now = fresh.value;
  return {
    ok: true,
    value:
      now !== null &&
      now.key === row.key &&
      now.postLink === row.postLink &&
      now.rippleStatus === row.rippleStatus,
  };
}

/** The refusal every row-shift guard returns. Written once so it reads the same. */
function rowMovedUnderUs(
  postId: string,
  rowNumber: number,
  during: string,
): { readonly ok: false; readonly kind: SheetsFailureKind; readonly error: string } {
  return {
    ok: false,
    kind: "TRANSIENT",
    error:
      `Sheet row ${rowNumber} is no longer the row Ripple read while ${during} ` +
      `for post ${postId} — it was deleted, moved, or a staff member answered ` +
      `it in the last moment. NOTHING was written or deleted, on purpose: at a ` +
      `shifted position the write would have hit a different creator's post. ` +
      `Retry; the operation is idempotent.`,
  };
}

/** The duplicate tie-break in {@link fetchHandoffSheetStaffRows}, written once. */
function beatsHeldStaffRow(
  candidate: HandoffSheetStaffRow,
  held: HandoffSheetStaffRow,
): boolean {
  const candidateSpoke = candidate.postLink.length > 0;
  const heldSpoke = held.postLink.length > 0;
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
    where: { id: postId, publishHandoff: "SHEET_PENDING", publishTransport: null },
    data: { publishHandoff: "SHEET_WRITTEN", publishHandoffAt: now },
  });
  return claimed.count;
}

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

/** The prefix a retracted row's status cell carries. Pinned so a test can read it. */
export const HANDOFF_ROW_SUPERSEDED = "SUPERSEDED";

/**
 * The prefix for a row whose CONTENT changed after a staff member had already
 * answered it (`post_link` filled). Not a retraction — the post DID go out — but
 * what went out no longer matches what Ripple holds. See
 * {@link syncHandoffSheetRowContent}'s race note.
 */
export const HANDOFF_ROW_CHANGED = "CHANGED";

/**
 * ⚠️ HISTORICAL SINCE 2026-09-06 — NOTHING WRITES THIS ANY MORE.
 *
 * It used to be the prefix for the OTHER reason a row stops being true: the post
 * left the schedule entirely (cancelled, deleted, sent back for approval,
 * stripped of its video). `SUPERSEDED` said "publish the newer row instead";
 * this one said "there is no newer row, do not publish this at all" — and left
 * the row in front of staff saying it. The owner overruled that (see
 * {@link retractLiveRows}): such a row is now DELETED.
 *
 * The constant is KEPT, not deleted, because the live sheet still holds rows
 * carrying this marker from before the change. They read as non-blank
 * `ripple_status`, which is what makes {@link retractLiveRows} and
 * {@link syncHandoffSheetRowContent} skip them, and a test pins that skip.
 * Column P's contract ("blank = live") is unchanged.
 */
export const HANDOFF_ROW_RETRACTED = "RETRACTED";

/** Title-cased platform names, matching the owner's own sheet convention. */
const PLATFORM_LABELS: Record<string, string> = {
  TIKTOK: "TikTok",
  INSTAGRAM: "Instagram",
  YOUTUBE: "YouTube",
  FACEBOOK: "Facebook",
};

function platformLabel(platform: string): string {
  return (
    PLATFORM_LABELS[platform] ??
    platform.charAt(0) + platform.slice(1).toLowerCase()
  );
}

interface HandoffTarget {
  readonly platform: string;
  readonly username: string;
}

/**
 * Unique (platform, handle) pairs, deterministically ordered — a post can
 * target several accounts, and `platform`/`account_handle` are single cells
 * (the owner's sheet is one row per POST, not one row per target), so multiple
 * targets are joined `", "`-separated, parallel by position between the two
 * cells. Exported so a test can pin the join order.
 */
export function uniqueSortedHandoffTargets(
  targets: readonly { connectedAccount: HandoffTarget }[],
): HandoffTarget[] {
  const seen = new Map<string, HandoffTarget>();
  for (const t of targets) {
    const key = `${t.connectedAccount.platform}\u0000${t.connectedAccount.username}`;
    seen.set(key, t.connectedAccount);
  }
  return [...seen.values()].sort((a, b) => {
    const ak = `${a.platform} (@${a.username})`;
    const bk = `${b.platform} (@${b.username})`;
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
}

/**
 * Build the append payload, in {@link HANDOFF_SHEET_HEADER_ROW} order.
 *
 * ⛔ THE SAFETY PROPERTY IS STRUCTURAL, NOT A RUNTIME CHECK: `values` below can
 * only ever hold an entry for a name in {@link RippleWrittenColumn} — a name in
 * {@link RIPPLE_NEVER_WRITE_COLUMNS} (or `ripple_status`, which starts blank
 * and is written only by {@link retractLiveRows}) is not a legal KEY of the
 * object, so there is no line of code that could put a real value there. Every
 * column this function does not populate falls through the `?? ""` and is sent
 * as an explicit empty string — safe on an APPEND because `values:append`
 * always creates a brand-new row; there is no existing staff answer in a row
 * that does not exist yet to overwrite.
 */
type RippleWrittenColumn = Exclude<
  HandoffColumnName,
  (typeof RIPPLE_NEVER_WRITE_COLUMNS)[number] | "ripple_status"
>;

/**
 * A boolean posting parameter, as a word rather than `true`/`false`.
 *
 * ⚠️ "" IS NOT "NO". A blank cell means the post has no target on that platform
 * and the question was never asked; "NO" means the creator answered it. On the
 * three compliance columns that difference is the whole point, so `null`
 * (YouTube's `madeForKids`, which is nullable precisely because COPPA must be
 * an EXPLICIT answer) stays blank rather than being read as a denial.
 */
function yesNo(value: boolean | null | undefined): string {
  return value === true ? "YES" : value === false ? "NO" : "";
}

/**
 * One cell for a per-platform setting.
 *
 * The owner's sheet is one row per POST, not per target, so a post that goes to
 * two accounts on the SAME platform has two answers and one cell to put them
 * in. Two different answers must never collapse into an unattributable
 * `"YES, NO"`, so with more than one target on the platform each value is
 * written beside its handle. The single-target case — the overwhelmingly common
 * one, and the only shape `isBatchEligible` allows — reads as a bare value.
 *
 * Sorted by handle so the cell is deterministic (a test can pin it, and a
 * re-sync rewrites identical bytes rather than churning the row).
 */
function platformSettingCell(
  targets: readonly HandoffTargetRow[],
  platform: string,
  render: (target: HandoffTargetRow) => string,
): string {
  const on = targets
    .filter((t) => t.connectedAccount.platform === platform)
    .sort((a, b) =>
      a.connectedAccount.username < b.connectedAccount.username ? -1 : 1,
    );
  const cells = on
    .map((t) => {
      const value = render(t).trim();
      if (!value) return "";
      return on.length > 1 ? `@${t.connectedAccount.username}: ${value}` : value;
    })
    .filter((cell) => cell.length > 0);
  return cells.join(" | ");
}

function buildAppendValues(
  post: PostForHandoff,
  now: Date,
): (string | number)[] {
  const { postDate, postTimeEt } = utcToEtCells(post.scheduledAt);
  const targets = uniqueSortedHandoffTargets(post.targets);

  const values: Partial<Record<RippleWrittenColumn, string>> = {
    // ═══ COMPLIANCE FIRST, IN THE ROW AS WELL AS IN THE HEADER ═════════════
    // These three are the creator's own disclosure answers. A partner who
    // posts without them files a false disclosure on the creator's account.
    yt_made_for_kids: platformSettingCell(post.targets, "YOUTUBE", (t) =>
      yesNo(t.youtubeMadeForKids),
    ),
    tt_your_brand: platformSettingCell(post.targets, "TIKTOK", (t) =>
      yesNo(t.tiktokIsBrandOrganic),
    ),
    tt_branded_content: platformSettingCell(post.targets, "TIKTOK", (t) =>
      yesNo(t.tiktokIsBrandedContent),
    ),
    // A link ONLY when there is a cover. Blank means "no cover — the platform
    // picks its own frame", which is the honest pre-cover behaviour; a link
    // that 404s would read as a broken cover instead of an absent one.
    cover_url:
      post.video && hasVideoCover(post.video)
        ? buildHandoffCoverUrl({ postId: post.id, videoId: post.video.id })
        : "",
    first_comment: post.firstComment ?? "",
    yt_title: platformSettingCell(post.targets, "YOUTUBE", (t) =>
      t.youtubeTitle ?? "",
    ),
    yt_privacy: platformSettingCell(post.targets, "YOUTUBE", (t) =>
      t.youtubePrivacy ?? "",
    ),
    yt_category_id: platformSettingCell(post.targets, "YOUTUBE", (t) =>
      t.youtubeCategoryId ?? "",
    ),
    ig_trial_reel: platformSettingCell(post.targets, "INSTAGRAM", (t) =>
      t.igTrialReelType ?? "",
    ),
    tt_privacy: platformSettingCell(post.targets, "TIKTOK", (t) =>
      t.tiktokPrivacyLevel ?? "",
    ),
    tt_allow_comment: platformSettingCell(post.targets, "TIKTOK", (t) =>
      yesNo(t.tiktokAllowComment),
    ),
    tt_allow_duet: platformSettingCell(post.targets, "TIKTOK", (t) =>
      yesNo(t.tiktokAllowDuet),
    ),
    tt_allow_stitch: platformSettingCell(post.targets, "TIKTOK", (t) =>
      yesNo(t.tiktokAllowStitch),
    ),
    creator_name: post.user?.name ?? "",
    platform: targets.map((t) => platformLabel(t.platform)).join(", "),
    account_handle: targets.map((t) => `@${t.username}`).join(", "),
    video_url: post.video
      ? buildHandoffVideoUrl({ postId: post.id, videoId: post.video.id })
      : "",
    caption: post.description,
    post_date: postDate,
    post_time_et: postTimeEt,
    post_id: post.id,
    hashtags: post.hashtags ?? "",
    handed_off: now.toISOString(),
    // ⛳ THE OTHER HALF OF THE ROW'S IDENTITY, and the reason `post_date` /
    // `post_time_et` above are now DISPLAY ONLY. Exact, unfolded, unrounded:
    // the ET pair cannot represent seconds and cannot tell 01:30 EDT from
    // 01:30 EST, and reading the identity back out of them is what stranded
    // boosted posts forever (boosted-rail-08/-09, boosted-writeback-01/-02).
    slot_utc: post.scheduledAt.toISOString(),
  };

  return HANDOFF_SHEET_HEADER_ROW.map((name) => values[name as RippleWrittenColumn] ?? "");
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
  if (!post || !isLegacySheetOwner(post)) {
    return {
      ok: false,
      kind: "POST_UNAVAILABLE",
      error: `Scheduled post ${postId} is unavailable to the legacy Sheet — nothing to hand off.`,
    };
  }

  let accessToken = args.accessToken;
  if (!accessToken) {
    const token = await getHandoffAccessToken(config);
    if (!token.ok) return token;
    accessToken = token.value;
  }

  // ═══ LOOK BEFORE YOU WRITE — FOR EVERY CALLER, NOT JUST THE SWEEP ═════════
  // `values:append` has no append-if-absent, so reading is the only way to make
  // "did this row already get written?" answerable. A FAILED read is "we do
  // not know", never "not present" — the latter is exactly the assumption that
  // appends the duplicate.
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
  // The answered row is right here in `existing.value`; `postLink` non-blank is
  // the published signal (see handoff-writeback.ts). Refusing is the only safe
  // answer: a second instruction in front of a human is not undoable.
  const answered = existing.value.find(
    (row) => row.postId === post.id && row.key !== key && row.postLink.length > 0,
  );
  if (answered) {
    return {
      ok: false,
      kind: "ALREADY_PUBLISHED",
      error:
        `Post ${postId} was ALREADY PUBLISHED by staff — sheet row ` +
        `${answered.rowNumber} carries "post_link" = ${answered.postLink} ` +
        `for the ${answered.scheduledAt} slot. Nothing was appended: a second ` +
        `live row would have the same video published twice. Reconcile row ` +
        `${answered.rowNumber} by hand; the post is not re-schedulable.`,
    };
  }

  // ═══ RETRACT THE ROWS THIS POST NO LONGER HAS ════════════════════════════
  const retracted = await retractLiveRows({
    config,
    accessToken,
    postId: post.id,
    exceptKey: key,
    rows: existing.value,
    // MARK, not delete: the replacement row is appended just below, and
    // `SUPERSEDED` is what points a staff member at it. See `retractLiveRows`.
    mode: "mark",
    note:
      `${HANDOFF_ROW_SUPERSEDED} ${now.toISOString()} — do NOT publish this ` +
      `row; this post moved to ${post.scheduledAt.toISOString()}.`,
  });
  // Fail CLOSED: a stale row we could not retract plus a new row we did append
  // is the double-post this whole function exists to prevent.
  if (!retracted.ok) return retracted;

  const appended = await appendHandoffSheetRow(
    config,
    accessToken,
    padHandoffAppendForLiveHeader(
      buildAppendValues(post, now),
      lastLiveHandoffHeader,
    ),
  );
  if (!appended.ok) return appended;

  // Confirmed written. See `confirmHandoffSheetRow` for why the CAS narrows to
  // SHEET_PENDING.
  try {
    await confirmHandoffSheetRow(postId, now);
  } catch (err) {
    return dbUnavailable(postId, "confirming the appended row", err);
  }

  return { ok: true, updatedRange: appended.value.updatedRange };
}

/**
 * One `PostTarget`, with every per-platform posting parameter the composer
 * collected. These are what a partner needs to post the post the CREATOR
 * composed rather than a plausible approximation of it — see the Q-AC block on
 * {@link HANDOFF_SHEET_HEADER_ROW}.
 */
interface HandoffTargetRow {
  readonly connectedAccount: HandoffTarget;
  readonly tiktokPrivacyLevel: string | null;
  readonly tiktokAllowComment: boolean;
  readonly tiktokAllowDuet: boolean;
  readonly tiktokAllowStitch: boolean;
  readonly tiktokIsBrandOrganic: boolean;
  readonly tiktokIsBrandedContent: boolean;
  readonly youtubeTitle: string | null;
  readonly youtubePrivacy: string | null;
  readonly youtubeCategoryId: string | null;
  readonly youtubeMadeForKids: boolean | null;
  readonly igTrialReelType: string | null;
}

interface PostForHandoff {
  publishTransport: string | null;
  publishHandoff: string | null;
  id: string;
  description: string;
  hashtags: string | null;
  firstComment: string | null;
  scheduledAt: Date;
  user: { name: string | null } | null;
  video: {
    id: string;
    filename: string;
    storagePath: string;
    coverImagePath: string | null;
    coverFrameMs: number | null;
  } | null;
  targets: HandoffTargetRow[];
}

/** The post read, split out so its result type can be named in a try/catch. */
function readPostForHandoff(postId: string): Promise<PostForHandoff | null> {
  return prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      publishTransport: true,
      publishHandoff: true,
      id: true,
      description: true,
      hashtags: true,
      // ⚠️ THIS SELECT IS THE REAL GATE. A field that is not listed here cannot
      // reach the Sheet no matter what `buildAppendValues` asks for — adding a
      // column above without adding its field here writes a silent blank.
      firstComment: true,
      scheduledAt: true,
      user: { select: { name: true } },
      video: {
        select: {
          id: true,
          filename: true,
          storagePath: true,
          // `coverCrop` is deliberately NOT selected: the crop never reaches
          // the Sheet as a value. `cover_url` is a stable link and the route
          // behind it re-reads the crop at click time, so a re-crop after
          // handoff needs no row rewrite.
          coverImagePath: true,
          coverFrameMs: true,
        },
      },
      targets: {
        select: {
          connectedAccount: { select: { platform: true, username: true } },
          tiktokPrivacyLevel: true,
          tiktokAllowComment: true,
          tiktokAllowDuet: true,
          tiktokAllowStitch: true,
          tiktokIsBrandOrganic: true,
          tiktokIsBrandedContent: true,
          youtubeTitle: true,
          youtubePrivacy: true,
          youtubeCategoryId: true,
          youtubeMadeForKids: true,
          igTrialReelType: true,
        },
      },
    },
  });
}

/**
 * The `ok: false` half every result type in this module shares, named once so a
 * single failure helper can satisfy all of them.
 */
type HandoffFailure = {
  readonly ok: false;
  readonly kind: HandoffFailureKind;
  readonly error: string;
  readonly missing?: readonly string[];
};

/** Every Prisma failure in this module, worded the same way. */
function dbUnavailable(
  postId: string,
  during: string,
  err: unknown,
): HandoffFailure {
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
 * Take every LIVE row this post has out of the staff's way, so they stop seeing
 * an instruction that is no longer true.
 *
 * ═══ 2026-09-06: A RETRACTION NOW DELETES THE ROW ══════════════════════════
 * Owner: *"deleting a boosted post isnt getting rid of it from the google sheet
 * for some reaosn"*. It was not a bug in the wiring — `DELETE /api/posts/[id]`
 * has always called {@link retractHandoffSheetRowsForPost}. It was what
 * retraction MEANT: this function wrote a "do NOT publish this row" note into
 * `ripple_status` and left the row sitting there. That was a deliberate choice
 * (the row was kept as an audit trail of what Ripple had once asked for), and
 * the owner has overruled it: a deleted post's row is GONE.
 *
 * ⚠️ ONLY the RETRACTION path deletes. The SUPERSEDE path (a reschedule, which
 * appends a replacement row) still MARKS, because `SUPERSEDED` is doing real
 * work there: it tells a staff member holding the old row that the newer row
 * beside it is the one to publish. `RETRACTED` said nothing a missing row does
 * not say better.
 *
 * ⛔ WHAT IS STILL NEVER TOUCHED, in either mode:
 *   · a row a staff member has ANSWERED (`post_link` non-blank). That cell is
 *     the only record the post actually went out; deleting the row would erase
 *     the evidence, and a hard delete is refused for such a post anyway.
 *   · a row that already carries ANY `ripple_status` — retracted, superseded or
 *     flagged. It has already been dealt with, and re-handling it is how a
 *     sweep double-counts.
 *   · every staff-owned column. The mark path writes `ripple_status` by the
 *     LIVE header letter (O on the 16-col sheet, P when leftover
 *     `creator_email` is still present) and nothing else.
 *
 * `exceptKey` is the row the caller is keeping — the slot it is about to
 * append, or absent when the post is leaving the schedule altogether.
 */
type RetractLiveRowsArgs = {
  config: HandoffSheetConfig;
  accessToken: string;
  postId: string;
  rows: readonly HandoffSheetStaffRow[];
  exceptKey?: string;
} & ({ mode: "mark"; note: string } | { mode: "delete" });

async function retractLiveRows(
  args: RetractLiveRowsArgs,
): Promise<SheetsResult<number>> {
  const { config, accessToken, postId, rows, exceptKey } = args;

  const targets = rows.filter(
    (row) =>
      row.postId === postId &&
      row.key !== exceptKey &&
      row.rippleStatus.length === 0 &&
      row.postLink.length === 0,
  );
  // An honest zero, and no Google call at all — which is also what makes a
  // RETRY of a delete idempotent: the rows are already gone, so there is
  // nothing left to match and nothing is deleted twice.
  if (targets.length === 0) return { ok: true, value: 0 };

  // ⚠️ Re-read EVERY target immediately before touching it. See
  // `refreshHandoffSheetRow`'s docblock: a concurrent delete shifts rows up,
  // and a positional write at a stale row number hits the wrong post.
  for (const row of targets) {
    const unchanged = await handoffRowUnchanged(config, accessToken, row);
    if (!unchanged.ok) return unchanged;
    if (!unchanged.value) {
      return rowMovedUnderUs(
        postId,
        row.rowNumber,
        args.mode === "delete"
          ? "deleting its sheet row"
          : "retracting its sheet row",
      );
    }
  }

  if (args.mode === "delete") {
    // ONE batchUpdate for the whole set. `deleteHandoffSheetRows` sorts
    // descending itself — see its docblock for why that is not the caller's
    // job — and Google applies the batch all-or-nothing, so there is no
    // partial-delete state to reconcile.
    return deleteHandoffSheetRows(
      config,
      accessToken,
      targets.map((row) => row.rowNumber),
    );
  }

  const column = liveHandoffColumnLetter("ripple_status", lastLiveHandoffHeader);
  let marked = 0;
  for (const row of targets) {
    const written = await updateHandoffSheetRange(
      config,
      accessToken,
      `${config.tab}!${column}${row.rowNumber}`,
      [[args.note]],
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
      /** How many LIVE rows were DELETED. `0` is a legitimate answer. */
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
 * Every exit path of a handed-off post (cancel, hard delete, re-hold for
 * approval, video detach) must take its Sheet row away, or a human publishes a
 * post the creator withdrew — to their real audience, irreversibly.
 *
 * ═══ 2026-09-06: THIS DELETES THE ROW, IT NO LONGER MARKS IT ═══════════════
 * Owner: *"deleting a boosted post isnt getting rid of it from the google sheet
 * for some reaosn"*. The wiring was always right; the MEANING of "retract" was
 * a note in `ripple_status` and a row that stayed. It is now a `deleteDimension`
 * — see {@link retractLiveRows} for what is still never touched, and
 * `deleteHandoffSheetRows` in ./client.ts for why the batch is ordered
 * descending.
 *
 * ⛔ NEVER REPORT SUCCESS FOR A RETRACTION THAT DID NOT HAPPEN. Every failure
 * comes back as a kind the caller must react to (alert, and refuse the
 * irreversible half of the exit); an `ok: true` here means Google acknowledged
 * the delete. NOT_CONFIGURED is a FAILURE, not a shrug: a `SHEET_WRITTEN` row
 * only exists because the Sheet WAS configured when it was appended, so an
 * unconfigured service holding one means the row is stranded and live.
 *
 * IDEMPOTENT: a retry finds no matching live row and answers `0`, so the caller
 * (which deletes the post AFTER this succeeds — see `app/api/posts/[id]/route.ts`)
 * can safely be retried after dying between the two.
 */
export async function retractHandoffSheetRowsForPost(
  postId: string,
  reason: string,
): Promise<HandoffRetractionResult> {
  let owner;
  try { owner = await prisma.scheduledPost.findUnique({ where: { id: postId }, select: { publishTransport: true, publishHandoff: true } }); }
  catch (err) { return dbUnavailable(postId, "checking publishing ownership", err); }
  if (!owner || !isLegacySheetOwner(owner)) return { ok: false, kind: "POST_UNAVAILABLE", error: "Post is unavailable to the legacy handoff transport." };
  const config = getHandoffSheetConfig();
  if (!config.configured) {
    return {
      ok: false,
      kind: "NOT_CONFIGURED",
      missing: config.missing,
      error:
        `The staff handoff Sheet is not configured on this service ` +
        `(${config.missing.join(", ")} missing or blank), so post ${postId}'s ` +
        `row could NOT be deleted (${reason}). If a row exists it is still LIVE ` +
        `and staff may publish it. Set ${HANDOFF_SHEET_ENV_VARS.join(" / ")} and retry.`,
    };
  }

  const token = await getHandoffAccessToken(config.value);
  if (!token.ok) return token;

  // A failed read is "we do not know", never "there is no row" — the same rule
  // the append path states. Not knowing must never look like a retraction.
  const rows = await fetchHandoffSheetRows(config.value, token.value);
  if (!rows.ok) return rows;

  const deleted = await retractLiveRows({
    config: config.value,
    accessToken: token.value,
    postId,
    rows: rows.value,
    mode: "delete",
  });
  if (!deleted.ok) return deleted;
  return { ok: true, retracted: deleted.value };
}

/**
 * ═══ THE CELLS THAT SAY *WHAT* TO POST ═════════════════════════════════════
 *
 * The staff row answers three separate questions, and each one has its own
 * repair mechanism because each one fails differently:
 *
 *   WHEN  — `post_date` / `post_time_et`. Repaired by APPENDING A NEW ROW and
 *           marking the old one `SUPERSEDED` (see `appendScheduledPostRow`).
 *           A new slot is a new `handoffSheetRowKey`, so the two rows coexist
 *           and staff can see the move happened. NOT this function's job.
 *   WHETHER — the row's existence. Repaired by
 *           {@link retractHandoffSheetRowsForPost}, which DELETES the row
 *           (2026-09-06). NOT this function's job either.
 *   WHAT  — these five. They change WITHOUT changing the slot, so the row keeps
 *           its key, `appendScheduledPostRow` correctly answers "already
 *           present" and appends nothing, and the row is left describing a
 *           video, a caption or a set of accounts the post no longer has. That
 *           hole is what this function closes, and it closes it by EDITING THE
 *           ROW IN PLACE — the only one of the three questions where a second
 *           row would be a duplicate instruction rather than a correction.
 *
 * ⛔ THE `satisfies` IS THE SAFETY PROPERTY, NOT A COMMENT: `RippleWrittenColumn`
 * excludes every {@link RIPPLE_NEVER_WRITE_COLUMNS} name (and `ripple_status`),
 * so adding one to this list does not compile. There is no way to reach a
 * staff-owned cell from here.
 */
export const HANDOFF_CONTENT_COLUMNS = [
  "platform",
  "account_handle",
  "video_url",
  "caption",
  "hashtags",
  // ═══ THE POSTING PARAMETERS RE-SYNC TOO (2026-09-01) ═══════════════════
  // Every one of these is a WHAT answer by the definition above: the creator
  // can change it without moving the slot, so the row keeps its key, nothing
  // appends, and a stale value would sit in front of a partner. For the three
  // COMPLIANCE columns a stale value is not a cosmetic error — it is a false
  // disclosure filed on the creator's account — so they are the LAST columns
  // that could be left out of this set.
  //
  // `cover_url` is here even though its VALUE rarely changes: the link is
  // derived from (postId, videoId) and the route re-reads the frame and crop
  // at click time, so a re-crop needs no rewrite. What it catches is the two
  // cases where the CELL itself must change — the video was swapped, or the
  // cover was removed and the cell must go BLANK again.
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
] as const satisfies readonly RippleWrittenColumn[];

/**
 * ⛔ DELIBERATELY NOT IN THE SET ABOVE, and why — so a later reader does not
 * "fix" an omission that is a decision:
 *
 *   `post_date` / `post_time_et` — the WHEN question. A moved slot is a NEW
 *     `handoffSheetRowKey`; rewriting these in place would silently retime a
 *     row a partner may already be working from, instead of superseding it
 *     visibly. Owned by `appendScheduledPostRow`.
 *   `slot_utc` — the OTHER half of the row's identity, and the WHEN question
 *     in its exact form. Same rule as `post_date`/`post_time_et` above: a
 *     moved slot is a NEW row, never a rewritten one. Rewriting this in place
 *     would silently retime a row a partner may already be working from AND
 *     re-key it out from under the sweep that is mid-scan.
 *   `post_id` — the row's IDENTITY. Rewriting it would orphan the row from
 *     every lookup that finds it.
 *   `handed_off` — the instant Ripple APPENDED this row. It is a fact about
 *     the append, not about the post; re-stamping it on every edit would
 *     destroy the tie-break `beatsHeldStaffRow` uses between duplicates.
 *   `creator_name` — not a posting instruction. A renamed account holder does
 *     not change what gets posted, and rewriting rows on a profile edit is
 *     Google quota spent on nothing.
 */

/**
 * Split column indices into ASCENDING CONTIGUOUS RUNS, so a set of columns
 * costs one `values.update` per run rather than one per column. Derived from
 * the live indices, never hardcoded, so a header reorder re-groups itself
 * instead of writing a value under the wrong heading.
 */
function contiguousRuns(indices: readonly number[]): number[][] {
  const runs: number[][] = [];
  for (const i of [...indices].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && i === last[last.length - 1] + 1) last.push(i);
    else runs.push([i]);
  }
  return runs;
}

/** What {@link syncHandoffSheetRowContent} answers. */
export type HandoffContentSyncResult =
  | {
      readonly ok: true;
      /** LIVE rows whose content cells were rewritten. `0` is legitimate. */
      readonly updated: number;
      /**
       * Rows a staff member had ALREADY answered when the change landed. Their
       * content cells were left ALONE and `ripple_status` was flagged — see the
       * race note below.
       */
      readonly conflicted: number;
    }
  | {
      readonly ok: false;
      readonly kind: HandoffFailureKind;
      readonly error: string;
      /** Present only for NOT_CONFIGURED. */
      readonly missing?: readonly string[];
    };

/**
 * ═══ REWRITE A LIVE HANDOFF ROW SO IT DESCRIBES THE POST AS IT IS NOW ══════
 *
 * The creator edited the caption, swapped the video, or changed which accounts
 * the post goes to — without moving it. The row in front of staff still carries
 * the OLD values, and nothing on the mutation path noticed, because the only
 * gate that reaches the Sheet is the publish-queue re-enqueue gate and a
 * content-only edit never trips it.
 *
 * ═══ THE STAFF-MID-POST RACE, AND WHY THIS DOES NOT OVERWRITE THEIR ANSWER ══
 * A staff member can be pasting a `post_link` at the exact moment the creator
 * saves a new caption. Nothing can prevent that. What matters is what the row
 * says AFTERWARDS, and the two outcomes must not be confused:
 *
 *   · `post_link` BLANK — nobody has published it. The row is an instruction
 *     for the future, so it is rewritten to the truth. This is the ordinary
 *     case.
 *   · `post_link` FILLED — the post is ALREADY LIVE on the creator's account
 *     with the OLD caption and the OLD cut. Rewriting the content cells here
 *     would destroy the only record of what was actually published, and would
 *     read as though staff had posted the new version. So the content cells are
 *     left EXACTLY as they are, and the DISAGREEMENT is written into
 *     `ripple_status` ({@link HANDOFF_ROW_CHANGED}) — Ripple's own column, so
 *     no staff answer is touched. The row then shows both halves: what went
 *     out, and that Ripple has since been told something else.
 *
 * A row that already carries ANY `ripple_status` is skipped outright: it is
 * either retracted, superseded, or already flagged by this function. That skip
 * is also what makes repeated calls IDEMPOTENT in the conflicted case, and
 * rewriting identical bytes is what makes them idempotent in the live one.
 *
 * ⛔ NEVER REPORTS A WRITE IT DID NOT MAKE. Every Google failure comes back as
 * a kind. `ok: true` means every cell this function decided to write was
 * acknowledged.
 *
 * ⛔ DOES NOT TOUCH `publishHandoff`. The marker's write-before-append ordering
 * (see this file's header) is untouched — this function neither sets nor clears
 * it, and never appends.
 */
export async function syncHandoffSheetRowContent(
  postId: string,
  now: Date = new Date(),
): Promise<HandoffContentSyncResult> {
  const config = getHandoffSheetConfig();
  if (!config.configured) {
    return {
      ok: false,
      kind: "NOT_CONFIGURED",
      missing: config.missing,
      error:
        `The staff handoff Sheet is not configured on this service ` +
        `(${config.missing.join(", ")} missing or blank), so post ${postId}'s ` +
        `row could NOT be brought up to date. If a row exists it still shows the ` +
        `OLD video, caption or accounts and staff may post from it. Set ` +
        `${HANDOFF_SHEET_ENV_VARS.join(" / ")} and retry.`,
    };
  }

  let post: Awaited<ReturnType<typeof readPostForHandoff>>;
  try {
    post = await readPostForHandoff(postId);
  } catch (err) {
    return dbUnavailable(postId, "reading the post to re-sync", err);
  }
  if (!post || !isLegacySheetOwner(post)) {
    return {
      ok: false,
      kind: "POST_UNAVAILABLE",
      error: `Scheduled post ${postId} is unavailable to the legacy Sheet — nothing to re-sync.`,
    };
  }

  const token = await getHandoffAccessToken(config.value);
  if (!token.ok) return token;

  // A failed read is "we do not know", never "there is no row" — the same rule
  // the append and retraction paths state.
  const rows = await fetchHandoffSheetRows(config.value, token.value);
  if (!rows.ok) return rows;

  // Located by `post_id` + the ET slot cells, both read BY NAME — never by
  // sheet position. `handoffSheetRowKey` is the same identity the recovery
  // sweep and the write-back use.
  const key = handoffSheetRowKey(post.id, post.scheduledAt);
  const values = buildAppendValues(post, now);
  const liveHeader = lastLiveHandoffHeader;
  const runs = contiguousRuns(
    HANDOFF_CONTENT_COLUMNS.map((name) =>
      liveHandoffColumnIndex(name, liveHeader),
    ),
  );

  let updated = 0;
  let conflicted = 0;
  for (const row of rows.value) {
    if (row.key !== key) continue;
    if (row.rippleStatus.length > 0) continue;

    // ⚠️ Every write below addresses a cell BY POSITION. A concurrent delete
    // (a retraction of some other post) shifts rows up, and a stale row number
    // would rewrite a DIFFERENT creator's caption. See
    // `refreshHandoffSheetRow`'s docblock.
    const unchanged = await handoffRowUnchanged(config.value, token.value, row);
    if (!unchanged.ok) return unchanged;
    if (!unchanged.value) {
      return rowMovedUnderUs(postId, row.rowNumber, "re-syncing its content");
    }

    if (row.postLink.length > 0) {
      const flagged = await updateHandoffSheetRange(
        config.value,
        token.value,
        `${config.value.tab}!${liveHandoffColumnLetter("ripple_status", liveHeader)}${row.rowNumber}`,
        [
          [
            `${HANDOFF_ROW_CHANGED} ${now.toISOString()} — this row was already ` +
              `posted; the creator has since edited the video, caption or ` +
              `accounts, so the live post no longer matches Ripple. The cells ` +
              `here are what YOU posted — left as-is on purpose.`,
          ],
        ],
      );
      if (!flagged.ok) return flagged;
      conflicted += 1;
      continue;
    }

    for (const run of runs) {
      const written = await updateHandoffSheetRange(
        config.value,
        token.value,
        `${config.value.tab}!${columnLetter(run[0])}${row.rowNumber}:` +
          `${columnLetter(run[run.length - 1])}${row.rowNumber}`,
        [run.map((i) => valueAtLiveColumn(i, values, liveHeader))],
      );
      if (!written.ok) return written;
    }
    updated += 1;
  }

  return { ok: true, updated, conflicted };
}

/** A durable Sheet marker prevents a new transport taking ownership between
 * this read and HTTP. Never hold a DB transaction across Google requests. */
function isLegacySheetOwner(post: { publishTransport: string | null; publishHandoff: string | null }): boolean {
  return isLegacyPublishTransport(post) && ["SHEET_PENDING", "SHEET_WRITTEN", "SHEET_PUBLISHED"].includes(post.publishHandoff ?? "");
}
