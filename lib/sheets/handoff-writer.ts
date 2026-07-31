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
} from "./handoff-config";
import {
  appendHandoffSheetRow,
  getHandoffAccessToken,
  type SheetsFailureKind,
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

  const token = await getHandoffAccessToken(config.value);
  if (!token.ok) return token;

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

  const appended = await appendHandoffSheetRow(config.value, token.value, [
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

  // Confirmed written. Narrow the CAS to SHEET_PENDING so a concurrent retry
  // cannot double-stamp, and so this can never resurrect a row an operator has
  // since taken back out of the handoff state by hand.
  await prisma.scheduledPost.updateMany({
    where: { id: postId, publishHandoff: "SHEET_PENDING" },
    data: { publishHandoff: "SHEET_WRITTEN", publishHandoffAt: now },
  });

  return { ok: true, updatedRange: appended.value.updatedRange };
}
