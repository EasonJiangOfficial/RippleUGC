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
 * The COMPLETE header row the owner types once, in order. Derived from the two
 * arrays rather than written out a third time, so the header can never drift
 * from what the writer sends or from what the write-back reads.
 */
export const HANDOFF_SHEET_HEADER_ROW = [
  ...HANDOFF_SHEET_COLUMNS,
  ...HANDOFF_SHEET_STAFF_COLUMNS,
] as const;

const POSTED_AT_COLUMN =
  HANDOFF_SHEET_COLUMNS.length +
  HANDOFF_SHEET_STAFF_COLUMNS.indexOf("Posted at (UTC)");
const POST_URLS_COLUMN =
  HANDOFF_SHEET_COLUMNS.length +
  HANDOFF_SHEET_STAFF_COLUMNS.indexOf("Post URLs");

export type HandoffFailureKind =
  /** Required environment variables are absent or blank. See `missing`. */
  | "NOT_CONFIGURED"
  /** The post row vanished, or has nothing to hand off. */
  | "POST_UNAVAILABLE"
  | SheetsFailureKind;

export type HandoffResult =
  | { readonly ok: true; readonly updatedRange: string }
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
 * the pinned header, which is 12 columns wide — single-letter territory — so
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
 * Read back the identity of EVERY row already in the staff sheet.
 *
 * Used only by the recovery sweep (`lib/sheets/handoff-recovery.ts`) — the
 * normal delivery path appends unconditionally, because at that moment nothing
 * can have been written yet. Returning a Set means one read serves a whole
 * batch of pending rows instead of one read per row.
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
    const postId = row[POST_ID_COLUMN] ?? "";
    const scheduledAt = row[SCHEDULED_AT_COLUMN] ?? "";
    // Skips the header row someone typed once ("Post ID" / "Scheduled for
    // (UTC)") for free: it produces a key no ScheduledPost can ever match.
    if (postId.length > 0 && scheduledAt.length > 0) {
      keys.add(handoffSheetRowKey(postId, scheduledAt));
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
  /** Column J, raw. "" when Sheets omitted it (trailing-empty). */
  readonly handedOffAt: string;
  /** Column K, raw. "" = staff have NOT said this went out. */
  readonly postedAt: string;
  /** Column L, raw. "" = no permalink supplied. */
  readonly postUrls: string;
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
  const read = await getHandoffSheetValues(
    config,
    accessToken,
    handoffSheetWritebackRange(config.tab),
  );
  if (!read.ok) return read;

  const byKey = new Map<string, HandoffSheetStaffRow>();
  read.value.forEach((row, index) => {
    // Sheets omits TRAILING empty cells, so a row staff have not touched comes
    // back with fewer than 12 entries. Every access is `?? ""`.
    const postId = (row[POST_ID_COLUMN] ?? "").trim();
    const scheduledAt = (row[SCHEDULED_AT_COLUMN] ?? "").trim();
    if (postId.length === 0 || scheduledAt.length === 0) return;

    const candidate: HandoffSheetStaffRow = {
      key: handoffSheetRowKey(postId, scheduledAt),
      handedOffAt: (row[HANDED_OFF_AT_COLUMN] ?? "").trim(),
      postedAt: (row[POSTED_AT_COLUMN] ?? "").trim(),
      postUrls: (row[POST_URLS_COLUMN] ?? "").trim(),
      // The read starts at row 1 of the tab (unbounded `A:L`), so the sheet's
      // own row number is the index + 1 — including the header at row 1.
      rowNumber: index + 1,
    };

    const held = byKey.get(candidate.key);
    if (!held || beatsHeldStaffRow(candidate, held)) {
      byKey.set(candidate.key, candidate);
    }
  });
  return { ok: true, value: byKey };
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
}): Promise<HandoffResult> {
  const { postId, config, now } = args;

  const post = await prisma.scheduledPost.findUnique({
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
  await confirmHandoffSheetRow(postId, now);

  return { ok: true, updatedRange: appended.value.updatedRange };
}
