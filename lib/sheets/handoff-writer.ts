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
  const col = (index: number): string => String.fromCharCode(65 + index);
  return `${tab}!${col(POST_ID_COLUMN)}:${col(SCHEDULED_AT_COLUMN)}`;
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
