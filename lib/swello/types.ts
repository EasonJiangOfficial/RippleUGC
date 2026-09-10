import { z } from "zod";

const id = z.number().int().positive();
const iso = z.string().datetime({ offset: true });
const platform = z.enum(["instagram", "tiktok", "youtube", "facebook"]);
// Scheduling handoff v1 (September 7): human-run accounts are assigned, then
// "in progress" while publishing. Both still belong to the scheduled group.
const state = z.enum(["scheduled", "queued", "assigned", "in progress", "posted", "failed", "cancelled"]);
const metric = z.number().finite().nonnegative().nullable();
const record = z.object({}).passthrough();

export const swelloAccountSchema = z
  .object({
    id,
    username: z.string().min(1),
    platform,
    schedulable: z.boolean(),
    unschedulable_reason: z.string().nullable(),
    facebook_linked: z.boolean(),
  })
  .passthrough();
export const swelloCreatorsSchema = z
  .object({
    data: z
      .object({
        creators: z.array(
          z
            .object({
              id,
              name: z.string(),
              status: z.string().min(1),
              accounts: z.array(swelloAccountSchema),
            })
            .passthrough(),
        ),
        unassigned_accounts: z.array(swelloAccountSchema),
      })
      .passthrough(),
  })
  .passthrough();

export const swelloPostSchema = z
  .object({
    object: z.literal("post"),
    id: z.string().min(1),
    platform,
    account: z.string().min(1),
    account_id: id.optional(),
    content_id: id.optional(),
    status: state,
    url: z.string().url().nullable(),
    posted_at: iso.nullable(),
    updated_at: iso.optional(),
    stats: z
      .object({
        views: metric,
        likes: metric,
        comments: metric,
        saves: metric.optional(),
        reach: metric.optional(),
      })
      .passthrough()
      .nullable(),
    failure_reason: z.string().nullable().optional(),
    late: z.boolean().optional(),
    posted_at_source: z.string().nullable().optional(),
    facebook: z.unknown().optional(),
  })
  .passthrough();
export const swelloPostsPageSchema = z
  .object({
    data: z
      .object({
        object: z.literal("list"),
        total: z.number().int().nonnegative(),
        has_more: z.boolean(),
        next_cursor: z.string().nullable(),
        metrics_as_of: iso.nullable(),
        posts: z.array(swelloPostSchema),
      })
      .passthrough(),
  })
  .passthrough();

export const swelloScheduleSchema = z
  .object({
    data: z
      .object({
        object: z.literal("schedule"),
        content_id: id,
        video: z
          .object({
            url: z.string().url(),
            bytes: z.number().int().nonnegative(),
            source_url: z.string().url().nullable(),
          })
          .passthrough(),
        posts: z
          .array(
            z
              .object({
                id: z.string().min(1),
                platform,
                account: z.string().min(1),
                account_id: id,
                status: state,
                scheduled_for: iso,
                requested_for: iso,
                jitter_minutes: z.number().finite(),
                post_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
              })
              .passthrough(),
          )
          .min(1),
        warnings: z.array(record),
      })
      .passthrough(),
  })
  .passthrough();

export const swelloCancellationSchema = z
  .object({
    data: z
      .object({
        object: z.literal("cancellation"),
        content_id: id,
        changed: z.array(
          z
            .object({
              id: z.string().min(1),
              platform,
              status: z.literal("cancelled"),
            })
            .passthrough(),
        ),
        unchanged: z.array(
          z
            .object({
              id: z.string().min(1),
              platform,
              status: state,
              reason: z.string(),
            })
            .passthrough(),
        ),
        warnings: z.array(record),
      })
      .passthrough(),
  })
  .passthrough();

export type SwelloCreators = z.infer<typeof swelloCreatorsSchema>;
export type SwelloPost = z.infer<typeof swelloPostSchema>;
export type SwelloPostsPage = z.infer<typeof swelloPostsPageSchema>;
export type SwelloSchedule = z.infer<typeof swelloScheduleSchema>;
export type SwelloCancellation = z.infer<typeof swelloCancellationSchema>;
export type SwelloPlatform = z.infer<typeof platform>;

export interface SwelloPostsQuery {
  platform?: readonly SwelloPlatform[];
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
  status?: "scheduled" | "posted" | "failed" | "all";
  updated_since?: string;
  client_reference?: string;
}
export interface SwelloScheduleInput {
  accounts: readonly number[];
  video_url: string;
  caption: string;
  scheduled_for: string;
  client_reference: string;
  title?: string;
  facebook_crosspost?: boolean;
  sound_url?: string;
  source_url?: string;
  force?: boolean;
}
export interface SwelloPatchInput {
  scheduled_for?: string;
  caption?: string;
  title?: string;
  sound_url?: string;
}

// ── Unpromised wire surface (docs/integrations/SWELLO-REMAINING-CUTOVER.md,
// contract correction 2026-09-10) ───────────────────────────────────────────
// Those exports do NOT promise a `client_reference` GET filter or
// `updated_since`, and `account_id`/`content_id` are optional on a post row
// (see swelloPostSchema above). So the reader may not assume the server
// filtered anything: it verifies every returned row against the local identity
// itself, and names which path it took. A silently ignored filter otherwise
// looks exactly like "no matching posts", i.e. it reads as "nothing to do".

/** Query fields we send that the partner has not confirmed it honours. */
export const SWELLO_UNPROMISED_QUERY_FIELDS = ["client_reference", "updated_since"] as const;
/** Row fields the schema types as optional, so their absence is not a mismatch
 * but also not proof of identity. */
export const SWELLO_UNPROMISED_ROW_FIELDS = ["account_id", "content_id", "updated_at"] as const;

/** The locally confirmed identifiers of one dispatched post: every one of these
 * came from our own request or from the provider's receipt for it. */
export interface SwelloLocalPostIdentity {
  clientReference: string;
  /** Local uppercase platform (INSTAGRAM/TIKTOK/YOUTUBE/FACEBOOK). */
  platform: string;
  remotePostId: string;
  remoteAccountId: number;
  remoteContentId: number;
}

/** Why a row that claims to be ours cannot be accepted as ours. Absence of an
 * optional identifier is a REFUSAL, not a tolerated gap: a row that cannot be
 * tied to the local post by a confirmed identifier stays unresolved. */
export type SwelloRowRejection =
  | "REFERENCE_COLLISION"
  | "PLATFORM_MISMATCH"
  | "ACCOUNT_ID_ABSENT"
  | "ACCOUNT_ID_MISMATCH"
  | "CONTENT_ID_ABSENT"
  | "CONTENT_ID_MISMATCH"
  | "CLIENT_REFERENCE_MISMATCH";

export type SwelloRowVerdict =
  /** Every confirmed identifier present on the row agrees with ours. */
  | { kind: "MATCH" }
  /** Some other post entirely. Only reachable when the server did not apply the
   * filter we asked for; it is evidence about the filter, never about us. */
  | { kind: "FOREIGN" }
  | { kind: "REJECTED"; reason: SwelloRowRejection };

/** Pure row verification. The caller must treat REJECTED as "stop, unresolved":
 * a contradicting row means the feed disagrees with our receipt, and nearby
 * account/time similarity does not authorize any local action. */
export function verifySwelloPostRow(row: SwelloPost, identity: SwelloLocalPostIdentity): SwelloRowVerdict {
  const reference = "client_reference" in row ? (row as { client_reference?: unknown }).client_reference : undefined;
  if (row.id !== identity.remotePostId) {
    // Our reference on somebody else's post id is a contradiction, not a
    // foreign row we may skip past.
    return reference !== undefined && reference === identity.clientReference
      ? { kind: "REJECTED", reason: "REFERENCE_COLLISION" }
      : { kind: "FOREIGN" };
  }
  if (row.platform.toUpperCase() !== identity.platform) return { kind: "REJECTED", reason: "PLATFORM_MISMATCH" };
  if (row.account_id === undefined) return { kind: "REJECTED", reason: "ACCOUNT_ID_ABSENT" };
  if (row.account_id !== identity.remoteAccountId) return { kind: "REJECTED", reason: "ACCOUNT_ID_MISMATCH" };
  if (row.content_id === undefined) return { kind: "REJECTED", reason: "CONTENT_ID_ABSENT" };
  if (row.content_id !== identity.remoteContentId) return { kind: "REJECTED", reason: "CONTENT_ID_MISMATCH" };
  if (reference !== undefined && reference !== identity.clientReference) return { kind: "REJECTED", reason: "CLIENT_REFERENCE_MISMATCH" };
  return { kind: "MATCH" };
}
