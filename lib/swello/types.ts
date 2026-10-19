import { z } from "zod";

const id = z.number().int().positive();
const iso = z.string().datetime({ offset: true });
const calendarDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const scheduledCalendarDate = z
  .string()
  .regex(calendarDatePattern)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime())
      && parsed.toISOString().slice(0, 10) === value;
  }, "Invalid calendar date");
const platform = z.enum(["instagram", "tiktok", "youtube", "facebook", "snapchat"]);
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
    /** Instagram rows only (absent elsewhere). Nullish so a row without it can
     * never fail the whole /v1/creators response (the 10-06 class). A
     * non-boolean reads as null (not eligible): it can never turn a trial reel
     * on, and it can never stop the sync for every deal. */
    trial_reel_eligible: z.boolean().nullish().catch(null),
  })
  .passthrough();
/** A creator's account list, minus accounts on platforms Ripple does not post
 * to. Production 2026-10-06: Swello returned a `snapchat` account (then
 * unsupported; Snapchat is a Boosted platform since 2026-10-18) and the
 * strict enum rejected the WHOLE /v1/creators response, so every account-sync
 * tick failed and auto-link, receipt and stuck-schedule reconciliation stopped
 * for every boosted deal. An unsupported platform is skipped; a malformed
 * account on a SUPPORTED platform still fails the parse. */
const SUPPORTED_PLATFORMS: ReadonlySet<string> = new Set(platform.options);
const swelloAccountListSchema = z
  .array(z.unknown())
  .transform((accounts) =>
    accounts.filter(
      (account) =>
        !(
          typeof account === "object" &&
          account !== null &&
          typeof (account as { platform?: unknown }).platform === "string" &&
          !SUPPORTED_PLATFORMS.has((account as { platform: string }).platform)
        ),
    ),
  )
  .pipe(z.array(swelloAccountSchema));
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
              accounts: swelloAccountListSchema,
            })
            .passthrough(),
        ),
        unassigned_accounts: swelloAccountListSchema,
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
    posted_at: z.union([iso, scheduledCalendarDate]).nullable(),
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
  .passthrough()
  .superRefine((post, context) => {
    if (
      post.posted_at
      && calendarDatePattern.test(post.posted_at)
      && post.posted_at_source !== "scheduled"
    ) {
      context.addIssue({
        code: "custom",
        path: ["posted_at"],
        message: "Date-only posted_at requires scheduled provenance",
      });
    }
  })
  .transform((post) => post.posted_at_source === "scheduled"
    ? { ...post, posted_at: null }
    : post);
/** client_reference is undocumented (spec §3): identity is proven by the
 * documented id, content_id, platform and account_id. An echo may only fail a
 * match by naming a DIFFERENT reference: absent or null is no echo, and case
 * is not identity (K19: a null echo blocked the receipt for good). */
export function swelloReferenceAgrees(echo: unknown, ours: string): boolean {
  return echo === undefined || echo === null || (typeof echo === "string" && echo.toLowerCase() === ours.toLowerCase());
}

/** The same rule as the account list, for GET /v1/posts. Production
 * 2026-10-16: the feed returned six `snapchat` posts (then unsupported) and the strict enum
 * rejected the WHOLE page, so no edit readback, receipt or status page could
 * be read ("Last change request was not confirmed" while Swello had already
 * moved the post). Ripple never posts to an unsupported platform, so those
 * rows are skipped; a malformed row on a SUPPORTED platform still fails. */
const swelloPostListSchema = z
  .array(z.unknown())
  .transform((posts) =>
    posts.filter(
      (post) =>
        !(
          typeof post === "object" &&
          post !== null &&
          typeof (post as { platform?: unknown }).platform === "string" &&
          !SUPPORTED_PLATFORMS.has((post as { platform: string }).platform)
        ),
    ),
  )
  .pipe(z.array(swelloPostSchema));
export const swelloPostsPageSchema = z
  .object({
    data: z
      .object({
        object: z.literal("list"),
        total: z.number().int().nonnegative(),
        has_more: z.boolean(),
        next_cursor: z.string().nullable(),
        metrics_as_of: iso.nullable(),
        posts: swelloPostListSchema,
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
  /** Only ever `true` (D8: never emit a false key). */
  trial_reel?: true;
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
