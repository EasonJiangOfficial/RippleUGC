/**
 * lib/discord/capacity.ts — HOW MANY CHANNELS ARE LEFT? Pure arithmetic over a
 * guild channel listing.
 *
 * ═══ THE CEILING IS NOT A FUTURE RISK, IT IS THE CURRENT STATE ═════════════
 * Discord caps a CATEGORY at 50 channels and a GUILD at 500. This product
 * creates TWO private channels per member (support and editing, in DIFFERENT
 * categories by an owner decision of 2026-08-15), so the support category
 * fills at the 50th member. On 2026-08-24 that is exactly what happened: the
 * last members of the tick failed with `[HTTP 400] Invalid Form Body (code
 * 50035)` and one of them had already had its support channel created — half
 * provisioned, with nothing anywhere saying why.
 *
 * ═══ WHY COUNT DISCORD'S LISTING RATHER THAN OUR OWN TABLE ═════════════════
 * `DiscordMemberProvision` knows only the channels WE created. The categories
 * also hold channels created by hand, and a channel deleted in Discord would
 * leave permanent phantom occupancy in our table — both directions produce a
 * count that disagrees with the only number Discord enforces. And the table
 * cannot answer the 500-per-GUILD question at all, because most of a guild's
 * channels are not ours.
 *
 * The cost of asking Discord is ONE request per tick — `GET /guilds/{id}/channels`
 * returns every channel with its `parent_id`, so occupancy for every category
 * AND the guild total come out of the same response. That is O(1) per tick, not
 * O(members): the rate-limit bucket is shared with the user-facing membership
 * check, so a per-member probe was never on the table.
 *
 * PURE: no fetch, no prisma, no env. It takes a listing and returns numbers.
 */
import type { DiscordChannel } from "./rest";

/** Discord's hard cap on channels inside one category. */
export const DISCORD_CATEGORY_CHANNEL_CAP = 50;

/**
 * Discord's hard cap on channels in one guild. ⚠️ OVERFLOW CATEGORIES DO NOT
 * RAISE IT. Adding a fourth category buys 50 more slots inside a budget that is
 * still 500 for the whole server, and a category is itself one of the 500.
 */
export const DISCORD_GUILD_CHANNEL_CAP = 500;

/** Remaining slots at or below which an operator is warned BEFORE the wall. */
export const DISCORD_CATEGORY_WARN_ROOM = 5;
export const DISCORD_GUILD_WARN_ROOM = 25;

/**
 * Live occupancy for one tick.
 *
 * ⚠️ DELIBERATELY MUTABLE. One tick creates up to `MAX_PROVISIONS_PER_TICK * 2`
 * channels against a snapshot taken once at the start of it. Without local
 * accounting the 40th create in a tick would still be measured against the
 * count from before the first, and the sweep would walk straight into the same
 * 400 it exists to avoid. `reserveChannelSlot` is that accounting.
 */
export interface DiscordChannelCapacity {
  /** categoryId -> number of channels whose `parent_id` is that category. */
  readonly childCount: Map<string, number>;
  /** Every channel in the guild, categories included. Against the 500 cap. */
  guildTotal: number;
  /**
   * Every channel id the listing returned, CATEGORIES INCLUDED. Free — it is
   * the same response the counts come from, so asking "does this channel still
   * exist?" costs no extra Discord call and the sweep stays O(1) per tick.
   *
   * ⚠️ ABSENCE IS NOT PROOF OF DELETION. `GET /guilds/{id}/channels` returns
   * only what the BOT can see, so a category the bot has no VIEW_CHANNEL on
   * (real: `Ripple-Creator-support-2`, 403) hides every channel inside it.
   * A reader must therefore check that the CATEGORY is in this set before it
   * treats a missing child as gone — see `deadChannelSteps` in ./provisioning.ts.
   * Not updated by `reserveChannelSlot`: it is a snapshot of what Discord
   * listed, not a running tally.
   */
  readonly channelIds: Set<string>;
}

/** Count a guild channel listing. Categories count toward the guild total
 *  (they are channels) and never toward their own child count. */
export function buildChannelCapacity(
  channels: readonly DiscordChannel[],
): DiscordChannelCapacity {
  const childCount = new Map<string, number>();
  const channelIds = new Set<string>();
  let guildTotal = 0;
  for (const channel of channels) {
    if (!channel || typeof channel.id !== "string") continue;
    guildTotal++;
    channelIds.add(channel.id);
    const parent = channel.parent_id;
    if (typeof parent === "string" && parent.length > 0) {
      childCount.set(parent, (childCount.get(parent) ?? 0) + 1);
    }
  }
  return { childCount, guildTotal, channelIds };
}

/** Channels currently filed under a category. */
export function categoryUsed(
  capacity: DiscordChannelCapacity,
  categoryId: string,
): number {
  return capacity.childCount.get(categoryId) ?? 0;
}

/** Free slots left in one category (never negative). */
export function categoryRoom(
  capacity: DiscordChannelCapacity,
  categoryId: string,
): number {
  return Math.max(0, DISCORD_CATEGORY_CHANNEL_CAP - categoryUsed(capacity, categoryId));
}

/** Free slots left in the whole guild (never negative). */
export function guildRoom(capacity: DiscordChannelCapacity): number {
  return Math.max(0, DISCORD_GUILD_CHANNEL_CAP - capacity.guildTotal);
}

/**
 * The FIRST category in the ordered list that still has room, or null when
 * every one of them is full. Order is the operator's: the base env var, then
 * `_2`, `_3`, … — so a new channel always lands in the earliest category that
 * can hold it and overflow stays a tail, not a shuffle.
 *
 * `capacity` omitted = no listing was available this tick. Falls back to the
 * FIRST id, which is exactly today's behaviour: better to attempt and get
 * Discord's own answer than to refuse a member over a read we could not make.
 */
export function pickCategoryWithRoom(
  categoryIds: readonly string[],
  capacity?: DiscordChannelCapacity | null,
): string | null {
  if (categoryIds.length === 0) return null;
  if (!capacity) return categoryIds[0];
  for (const id of categoryIds) {
    if (categoryRoom(capacity, id) > 0) return id;
  }
  return null;
}

/** Book a slot we are about to use, so later creates in the SAME tick see it. */
export function reserveChannelSlot(
  capacity: DiscordChannelCapacity,
  categoryId: string,
): void {
  capacity.childCount.set(categoryId, categoryUsed(capacity, categoryId) + 1);
  capacity.guildTotal++;
}

/** `"3/50 used, 47 free"` — the same sentence for a log, an alert and a health row. */
export function describeCategoryRoom(
  capacity: DiscordChannelCapacity,
  categoryId: string,
): string {
  const used = categoryUsed(capacity, categoryId);
  return `${used}/${DISCORD_CATEGORY_CHANNEL_CAP} used, ${categoryRoom(capacity, categoryId)} free`;
}
