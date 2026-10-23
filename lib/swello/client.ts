import { z } from "zod";
import {
  SWELLO_ORIGIN,
  validateSwelloConfig,
  type SwelloConfig,
} from "./config";
import { SwelloError, swelloRetryAfter } from "./errors";
import {
  swelloCreatorsSchema,
  swelloPostSchema,
  swelloPostsPageSchema,
  swelloScheduleSchema,
  swelloCancellationSchema,
  type SwelloCreators,
  type SwelloPostsPage,
  type SwelloPost,
  type SwelloSchedule,
  type SwelloCancellation,
  type SwelloPostsQuery,
  type SwelloScheduleInput,
  type SwelloPatchInput,
} from "./types";

const httpsUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  });
const iso = z.string().datetime({ offset: true });
const scheduleInput = z
  .object({
    accounts: z
      .array(z.number().int().positive())
      .min(1)
      .max(10)
      .refine((ids) => new Set(ids).size === ids.length),
    video_url: httpsUrl,
    caption: z.string().refine((value) => value.trim().length > 0),
    scheduled_for: iso,
    client_reference: z.string().refine((value) => value.trim().length > 0),
    title: z.string().optional(),
    facebook_crosspost: z.boolean().optional(),
    trial_reel: z.literal(true).optional(),
    sound_url: httpsUrl.optional(),
    source_url: httpsUrl.optional(),
    force: z.boolean().optional(),
  })
  .strict();
const patchInput = z
  .object({
    scheduled_for: iso.optional(),
    caption: z.string().optional(),
    title: z.string().optional(),
    sound_url: httpsUrl.optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined));
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(value);
    return (
      Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  });
const queryInput = z
  .object({
    platform: z
      .array(z.enum(["instagram", "tiktok", "youtube", "facebook"]))
      .min(1)
      .optional(),
    since: date.optional(),
    until: date.optional(),
    limit: z.number().int().min(1).max(500).optional(),
    cursor: z.string().min(1).optional(),
    status: z.enum(["scheduled", "posted", "failed", "all"]).optional(),
    updated_since: iso.optional(),
    client_reference: z.string().min(1).optional(),
  })
  .strict();

const lenientPostsPageSchema = z
  .object({
    data: z
      .object({
        object: z.literal("list"),
        has_more: z.boolean(),
        next_cursor: z.string().nullable().optional(),
        posts: z.array(z.unknown()),
      })
      .passthrough(),
  })
  .passthrough();
export type SwelloPostRows = {
  rows: SwelloPost[];
  hasMore: boolean;
  nextCursor: string | null;
  /** Rows that failed the strict post schema and were ignored. */
  skipped: number;
  /** Their raw platform, account_id and times only: a row Ripple cannot read
   * may still be one of its posts, so it is never proof of absence unless its
   * own account or time rules it out (K6). */
  unparsed: SwelloUnparsedRow[];
};

/** The documented identity fields of a feed row the strict schema rejected, raw. */
export type SwelloUnparsedRow = { platform: unknown; account_id: unknown; requested_for?: unknown; scheduled_for?: unknown; posted_at?: unknown };

function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new SwelloError("INVALID_INPUT", "REFUSED");
  return result.data;
}

function postsPath(query: SwelloPostsQuery): string {
  const checked = input(queryInput, query);
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(checked))
    if (value !== undefined)
      params.set(key, Array.isArray(value) ? value.join(",") : String(value));
  return `/v1/posts${params.size ? `?${params}` : ""}`;
}

/** Pure payload validation for producers before credit authorization. Preserves
 * caption bytes; validation never trims content or makes a network request. */
export function validateSwelloScheduleInput(
  value: unknown,
): SwelloScheduleInput {
  return input(scheduleInput, value);
}

/** Server/worker client. Every method performs exactly one HTTP request except
 * the explicit page iterator. Mutations are never retried here, even with an
 * idempotency key: the supplied contracts do not guarantee idempotent replay
 * or reference lookup. Unknown commits without known IDs remain unresolved. */
export class SwelloClient {
  private readonly config: Required<SwelloConfig>;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private retryAt = 0;

  constructor(
    config: SwelloConfig,
    dependencies: { fetch?: typeof fetch; now?: () => number } = {},
  ) {
    this.config = validateSwelloConfig(config);
    this.fetcher = dependencies.fetch ?? fetch;
    this.now = dependencies.now ?? Date.now;
  }

  private async request(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<unknown> {
    const mutation = method !== "GET";
    if (this.retryAt > this.now())
      throw new SwelloError(
        "BACKOFF",
        mutation ? "REFUSED" : "READ_FAILED",
        null,
        this.retryAt - this.now(),
      );
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetcher(`${SWELLO_ORIGIN}${path}`, {
          method,
          redirect: "error",
          cache: "no-store",
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${this.config.apiKey}`,
            Accept: "application/json",
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
            ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        throw new SwelloError(
          controller.signal.aborted ? "TIMEOUT" : "TRANSPORT",
          mutation ? "UNKNOWN_COMMIT" : "READ_FAILED",
        );
      }
      const retryAfterMs = swelloRetryAfter(
        response.headers.get("retry-after"),
        this.now(),
      );
      if (retryAfterMs !== null)
        this.retryAt = Math.max(this.retryAt, this.now() + retryAfterMs);
      let envelope: unknown;
      try {
        envelope = await response.json();
      } catch {
        envelope = undefined;
      }
      if (!response.ok) {
        // An HTTP error does not prove an earlier attempt with this key never
        // committed. Only validated operation-specific evidence may settle it.
        throw new SwelloError(
          "HTTP",
          mutation ? "UNKNOWN_COMMIT" : "READ_FAILED",
          response.status,
          retryAfterMs,
          envelope,
        );
      }
      if (envelope === undefined)
        throw new SwelloError(
          "INVALID_RESPONSE",
          mutation ? "UNKNOWN_COMMIT" : "READ_FAILED",
          response.status,
        );
      return envelope;
    } finally {
      clearTimeout(timeout);
    }
  }

  private decode<T>(
    // Input is `unknown`: a schema may transform (e.g. the creators list drops
    // accounts on platforms Ripple does not post to), so in != out.
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    envelope: unknown,
    mutation = false,
  ): T {
    const parsed = schema.safeParse(envelope);
    if (!parsed.success)
      throw new SwelloError(
        "INVALID_RESPONSE",
        mutation ? "UNKNOWN_COMMIT" : "READ_FAILED",
        null,
        null,
        envelope,
      );
    return parsed.data;
  }

  async creators(): Promise<SwelloCreators> {
    const result = this.decode(
      swelloCreatorsSchema,
      await this.request("GET", "/v1/creators"),
    );
    const creatorIds = result.data.creators.map((creator) => creator.id);
    const accountIds = [
      ...result.data.creators.flatMap((creator) => creator.accounts),
      ...result.data.unassigned_accounts,
    ].map((account) => account.id);
    if (
      new Set(creatorIds).size !== creatorIds.length ||
      new Set(accountIds).size !== accountIds.length
    )
      throw new SwelloError(
        "INVALID_RESPONSE",
        "READ_FAILED",
        null,
        null,
        result,
      );
    return result;
  }

  /** Its schema is not supplied in the confirmed contract. */
  capabilities(): Promise<unknown> {
    return this.request("GET", "/v1/capabilities");
  }

  async posts(query: SwelloPostsQuery = {}): Promise<SwelloPostsPage> {
    const result = this.decode(
      swelloPostsPageSchema,
      await this.request("GET", postsPath(query)),
    );
    if (result.data.has_more && !result.data.next_cursor)
      throw new SwelloError("PAGINATION", "READ_FAILED", null, null, result);
    return result;
  }

  /** One page of GET /v1/posts with every row parsed on its own. A malformed
   * or foreign row is skipped (counted), never a reason to drop the page; only
   * the list envelope itself must be valid. Callers match rows by documented
   * identity (id, content_id, platform, account_id when present). */
  async postsPage(query: SwelloPostsQuery = {}): Promise<SwelloPostRows> {
    const envelope = this.decode(
      lenientPostsPageSchema,
      await this.request("GET", postsPath(query)),
    );
    const { has_more: hasMore, next_cursor: nextCursor, posts } = envelope.data;
    if (hasMore && !nextCursor)
      throw new SwelloError("PAGINATION", "READ_FAILED");
    const rows: SwelloPost[] = [];
    const unparsed: SwelloPostRows["unparsed"] = [];
    for (const row of posts) {
      const parsed = swelloPostSchema.safeParse(row);
      if (parsed.success) rows.push(parsed.data);
      else {
        const raw = row && typeof row === "object" ? row as Record<string, unknown> : {};
        unparsed.push({ platform: raw.platform, account_id: raw.account_id, requested_for: raw.requested_for, scheduled_for: raw.scheduled_for, posted_at: raw.posted_at });
      }
    }
    return { rows, hasMore, nextCursor: nextCursor ?? null, skipped: unparsed.length, unparsed };
  }

  async *postPages(
    query: SwelloPostsQuery = {},
  ): AsyncGenerator<SwelloPostsPage> {
    const seen = new Set<string>();
    let cursor = query.cursor;
    if (cursor) seen.add(cursor);
    for (let pageNumber = 0; pageNumber < this.config.maxPages; pageNumber++) {
      const page = await this.posts({
        ...query,
        ...(cursor ? { cursor } : {}),
      });
      const next = page.data.next_cursor;
      if (page.data.has_more && next && seen.has(next))
        throw new SwelloError("PAGINATION", "READ_FAILED", null, null, page);
      yield page;
      if (!page.data.has_more) return;
      if (next) {
        seen.add(next);
        cursor = next;
      }
    }
    throw new SwelloError("PAGINATION", "READ_FAILED");
  }

  async allPosts(query: SwelloPostsQuery = {}): Promise<SwelloPost[]> {
    const posts: SwelloPost[] = [];
    const identities = new Map<string, number | undefined>();
    for await (const page of this.postPages(query)) {
      for (const post of page.data.posts) {
        if (
          identities.has(post.id) &&
          identities.get(post.id) !== post.account_id
        )
          throw new SwelloError("INVALID_RESPONSE", "READ_FAILED");
        identities.set(post.id, post.account_id);
        posts.push(post);
      }
    }
    return posts;
  }

  async schedule(
    value: SwelloScheduleInput,
    idempotencyKey: string,
  ): Promise<SwelloSchedule> {
    const checked = validateSwelloScheduleInput(value);
    // Caller persists local identifiers BEFORE sending. Neither supplied
    // contract promises a replay window; a timeout is not authority to resend.
    if (
      typeof idempotencyKey !== "string" ||
      !idempotencyKey.trim() ||
      /[\r\n]/.test(idempotencyKey)
    )
      throw new SwelloError("INVALID_INPUT", "REFUSED");
    const result = this.decode(
      swelloScheduleSchema,
      await this.request("POST", "/v1/schedule", checked, idempotencyKey),
      true,
    );
    const ids = result.data.posts.map((post) => post.account_id);
    if (
      ids.length !== checked.accounts.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !checked.accounts.includes(id)) ||
      new Set(result.data.posts.map((post) => post.id)).size !== ids.length
    ) {
      throw new SwelloError(
        "INVALID_RESPONSE",
        "UNKNOWN_COMMIT",
        null,
        null,
        result,
      );
    }
    return result;
  }

  /** The PATCH success body is deliberately unknown until its contract lands.
   * A 2xx body is returned for reconciliation, not interpreted as full success. */
  patch(contentId: number, value: SwelloPatchInput): Promise<unknown> {
    input(z.number().int().positive(), contentId);
    return this.request(
      "PATCH",
      `/v1/schedule/${encodeURIComponent(String(contentId))}`,
      input(patchInput, value),
    );
  }

  async cancel(contentId: number): Promise<SwelloCancellation> {
    input(z.number().int().positive(), contentId);
    const result = this.decode(
      swelloCancellationSchema,
      await this.request(
        "DELETE",
        `/v1/schedule/${encodeURIComponent(String(contentId))}`,
      ),
      true,
    );
    const posts = [...result.data.changed, ...result.data.unchanged];
    if (
      result.data.content_id !== contentId ||
      new Set(posts.map((post) => post.id)).size !== posts.length
    )
      throw new SwelloError(
        "INVALID_RESPONSE",
        "UNKNOWN_COMMIT",
        null,
        null,
        result,
      );
    return result;
  }
}
