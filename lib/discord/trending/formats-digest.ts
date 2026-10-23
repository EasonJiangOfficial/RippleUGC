/**
 * lib/discord/trending/formats-digest.ts — the daily "viral formats" embed that
 * rides along the platform trending-drop sweep (worker/trending-drops.ts).
 *
 * Owner, 2026-09-27: "load viral videos and fomrats from the inspriatoin
 * library into the ripple discord server channel everyday". The video half is
 * the existing trending drop; this is the formats half.
 *
 * Selection rule: published formats as the Inspiration page lists them
 * (listPublishedTrendingFormats — same 2+ post and live-thumbnail filters),
 * minus any format this feed posted in the last 14 days (or ever, via the
 * backfill script's day < 0 rows), newest
 * `trendingSince` first, capped at the feed's maxPerDrop.
 *
 * Idempotency: one DiscordFormatDigest row per (feed, UTC day). The row is
 * claimed BEFORE any Discord call, so two concurrent runs post once. A failed
 * send is recorded, never thrown; the next day's sweep tries again.
 */
import { prisma } from "@/lib/prisma";
import { appUrl } from "@/lib/email/app-url";
import { listPublishedTrendingFormats, type TrendingFormatView } from "@/lib/inspiration/trending-formats";
import { postChannelEmbed, type DiscordEmbed, type DiscordFailure, type DiscordResult } from "@/lib/discord/rest";
import { mintNonce } from "./deliver";

export const FORMAT_NO_REPEAT_DAYS = 14;

export type FormatDigestOutcome =
  | { readonly status: "already_claimed" }
  | { readonly status: "empty" }
  | { readonly status: "sent"; readonly formatIds: readonly string[]; readonly messageId: string }
  /** `failure` lets the sweep honour a 429 and stop a refusing community
   *  channel (worker/trending-drops.ts), as it does for a drop. */
  | { readonly status: "failed"; readonly errorKind: string; readonly failure: DiscordFailure };

/** Pure: drop recently posted formats, newest trend first, take `max`. */
export function pickFormatsForDigest(
  formats: readonly TrendingFormatView[],
  recentlyPostedIds: ReadonlySet<string>,
  max: number,
): TrendingFormatView[] {
  return formats
    .filter((f) => !recentlyPostedIds.has(f.id))
    .sort((a, b) => b.trendingSince.localeCompare(a.trendingSince))
    .slice(0, Math.max(0, max));
}

function clamp(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

function compact(n: number): string {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

/** Pure: one embed, one field per format, linking its top example video. */
export function buildFormatsDigestEmbed(
  formats: readonly TrendingFormatView[],
  inspirationUrl: string,
): DiscordEmbed {
  const tops = formats.map((f) => [...f.exampleVideos].sort((a, b) => b.viewCount - a.viewCount)[0]);
  const thumb = tops.find((v) => v?.thumbnailUrl)?.thumbnailUrl;
  return {
    title: "Today's viral formats",
    url: inspirationUrl,
    color: 0x5865f2,
    description: `Formats trending in the Ripple inspiration library. [Browse them all](${inspirationUrl})`,
    ...(thumb ? { thumbnail: { url: thumb } } : {}),
    fields: formats.map((f, i) => {
      const top = tops[i];
      const example = top ? `\n[Example](${top.postUrl}) · ${compact(top.viewCount)} views` : "";
      return { name: clamp(f.name, 256) || "Format", value: clamp(f.description, 1024 - example.length) + example || "—" };
    }),
    footer: { text: "Ripple inspiration library" },
  };
}

/** The slice of Prisma this module touches — injectable for tests. */
export interface FormatDigestDb {
  discordFormatDigest: {
    create(args: { data: { feedConfigId: string; day: number } }): Promise<{ id: string }>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
    findMany(args: {
      where: { feedConfigId: string; status: string; OR: [{ day: { gt: number } }, { day: { lt: 0 } }] };
      select: { formatIds: true };
    }): Promise<{ formatIds: string[] }[]>;
  };
}

export interface FormatDigestDeps {
  readonly db: FormatDigestDb;
  readonly listFormats: () => Promise<TrendingFormatView[]>;
  readonly postEmbed: (
    botToken: string,
    channelId: string,
    embed: DiscordEmbed,
    nonce: string,
  ) => Promise<DiscordResult<{ id: string }>>;
}

const defaultDeps: FormatDigestDeps = {
  db: prisma as unknown as FormatDigestDb,
  listFormats: () => listPublishedTrendingFormats(),
  postEmbed: postChannelEmbed,
};

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

export async function postFormatsDigest(
  input: {
    readonly feedConfigId: string;
    readonly channelId: string;
    readonly botToken: string;
    readonly maxPerDrop: number;
    readonly day: number;
    readonly now: Date;
  },
  deps: FormatDigestDeps = defaultDeps,
): Promise<FormatDigestOutcome> {
  const { db } = deps;
  let claim: { id: string };
  try {
    claim = await db.discordFormatDigest.create({ data: { feedConfigId: input.feedConfigId, day: input.day } });
  } catch (err) {
    if (isUniqueViolation(err)) return { status: "already_claimed" };
    throw err;
  }

  const recent = await db.discordFormatDigest.findMany({
    // day < 0 = a backfill batch (scripts/discord-backfill-inspiration.ts):
    // those formats are posted for good, never re-posted by the daily digest.
    where: {
      feedConfigId: input.feedConfigId,
      status: "SENT",
      OR: [{ day: { gt: input.day - FORMAT_NO_REPEAT_DAYS } }, { day: { lt: 0 } }],
    },
    select: { formatIds: true },
  });
  const recentIds = new Set(recent.flatMap((r) => r.formatIds));
  const picked = pickFormatsForDigest(await deps.listFormats(), recentIds, input.maxPerDrop);

  if (picked.length === 0) {
    await db.discordFormatDigest.update({ where: { id: claim.id }, data: { status: "EMPTY" } });
    console.log(`[discord-format-digest] feed ${input.feedConfigId}: no new formats today, posted nothing`);
    return { status: "empty" };
  }

  const formatIds = picked.map((f) => f.id);
  const embed = buildFormatsDigestEmbed(picked, `${appUrl()}/inspiration`);
  const result = await deps.postEmbed(input.botToken, input.channelId, embed, mintNonce());

  if (!result.ok) {
    await db.discordFormatDigest.update({
      where: { id: claim.id },
      data: { status: "FAILED", formatIds, lastErrorKind: result.failure.kind },
    });
    console.error(
      `[discord-format-digest] feed ${input.feedConfigId}: send failed (${result.failure.kind}): ${result.failure.message}`,
    );
    return { status: "failed", errorKind: result.failure.kind, failure: result.failure };
  }

  await db.discordFormatDigest.update({
    where: { id: claim.id },
    data: { status: "SENT", formatIds, discordMessageId: result.value.id, sentAt: input.now },
  });
  return { status: "sent", formatIds, messageId: result.value.id };
}
