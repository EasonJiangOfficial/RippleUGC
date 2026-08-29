/**
 * CATEGORY OVERFLOW — the pure half.
 *
 * Discord caps a category at 50 channels. On 2026-08-23 the owner's guild hit
 * it (Ripple-Creator-support-1 and Editor-chats-1 both 50/50) and five real
 * members were left with no channels, one of them half provisioned. The owner
 * had already created the replacement categories and set
 * `DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2` / `DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2`
 * on Railway and Vercel — and nothing in the code read them.
 *
 * These are the pieces with no I/O: which categories a role resolves to, how
 * many slots each has left, and whether Discord's own explanation survives.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resolveChannelCategoryId,
  resolveChannelCategoryIds,
  nextOverflowCategoryEnvVar,
  overflowCategoryEnvVars,
  MAX_OVERFLOW_CATEGORIES,
} from "../community-config";
import {
  buildChannelCapacity,
  categoryRoom,
  describeCategoryRoom,
  guildRoom,
  pickCategoryWithRoom,
  reserveChannelSlot,
  DISCORD_CATEGORY_CHANNEL_CAP,
  DISCORD_GUILD_CHANNEL_CAP,
} from "../capacity";
import { discordErrorMessage, discordFieldErrors } from "../rest";
import type { DiscordChannel } from "../rest";

const SUPPORT_1 = "1538082222425251910";
const SUPPORT_2 = "1543273626286039180";
const SUPPORT_3 = "1543273626286039181";
const EDITING_1 = "1538103069068501122";
const EDITING_2 = "1543273723623252040";
const EDITOR_CAT = "1500000000000000001";

const CONFIG = {
  creatorSupportCategoryId: SUPPORT_1,
  creatorEditorChatCategoryId: EDITING_1,
};

const ENV_KEYS = [
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2",
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_3",
  "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2",
  "DISCORD_EDITOR_CATEGORY_ID",
  "DISCORD_EDITOR_CATEGORY_ID_2",
] as const;

let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** `n` channels filed under `parent`, plus the category row itself. */
function channels(parent: string, n: number): DiscordChannel[] {
  const out: DiscordChannel[] = [{ id: `cat-${parent}`, type: 4, parent_id: null }];
  for (let i = 0; i < n; i++) out.push({ id: `${parent}-${i}`, type: 0, parent_id: parent });
  return out;
}

describe("the chain of categories for one role", () => {
  it("is a ONE-element list when no overflow var is set — today's behaviour", () => {
    expect(resolveChannelCategoryIds(CONFIG, "support", false)).toEqual([SUPPORT_1]);
    expect(resolveChannelCategoryIds(CONFIG, "editing", false)).toEqual([EDITING_1]);
    expect(resolveChannelCategoryId(CONFIG, "support", false)).toBe(SUPPORT_1);
  });

  it("appends _2, _3 … in order", () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_2;
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_3 = SUPPORT_3;
    expect(resolveChannelCategoryIds(CONFIG, "support", false)).toEqual([
      SUPPORT_1,
      SUPPORT_2,
      SUPPORT_3,
    ]);
  });

  it("treats a GAP in the numbering as a shorter chain, not a hard stop", () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_3 = SUPPORT_3;
    expect(resolveChannelCategoryIds(CONFIG, "support", false)).toEqual([SUPPORT_1, SUPPORT_3]);
  });

  it("never lets one role's overflow leak into another's", () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_2;
    process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2 = EDITING_2;
    process.env.DISCORD_EDITOR_CATEGORY_ID = EDITOR_CAT;
    expect(resolveChannelCategoryIds(CONFIG, "support", false)).toEqual([SUPPORT_1, SUPPORT_2]);
    expect(resolveChannelCategoryIds(CONFIG, "editing", false)).toEqual([EDITING_1, EDITING_2]);
    // A Ripple EDITOR's own pair still goes to the STAFF category, both kinds.
    expect(resolveChannelCategoryIds(CONFIG, "support", true)).toEqual([EDITOR_CAT]);
    expect(resolveChannelCategoryIds(CONFIG, "editing", true)).toEqual([EDITOR_CAT]);
  });

  it("drops a non-snowflake and de-duplicates a repeated id", () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = "<#not-an-id>";
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_3 = SUPPORT_1;
    expect(resolveChannelCategoryIds(CONFIG, "support", false)).toEqual([SUPPORT_1]);
  });

  it("names the NEXT variable an operator should set", () => {
    expect(nextOverflowCategoryEnvVar("support", false)).toBe(
      "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2",
    );
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = SUPPORT_2;
    expect(nextOverflowCategoryEnvVar("support", false)).toBe(
      "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_3",
    );
    expect(nextOverflowCategoryEnvVar("editing", false)).toBe(
      "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2",
    );
    expect(nextOverflowCategoryEnvVar("editing", true)).toBe("DISCORD_EDITOR_CATEGORY_ID_2");
  });

  it("offers a bounded number of overflow names", () => {
    const names = overflowCategoryEnvVars("X");
    expect(names).toHaveLength(MAX_OVERFLOW_CATEGORIES);
    expect(names[0]).toBe("X_2");
    expect(names[names.length - 1]).toBe(`X_${MAX_OVERFLOW_CATEGORIES + 1}`);
  });
});

describe("counting a guild channel listing", () => {
  it("counts children per category and every channel toward the guild total", () => {
    const capacity = buildChannelCapacity([...channels(SUPPORT_1, 50), ...channels(EDITING_1, 3)]);
    expect(categoryRoom(capacity, SUPPORT_1)).toBe(0);
    expect(categoryRoom(capacity, EDITING_1)).toBe(DISCORD_CATEGORY_CHANNEL_CAP - 3);
    // 50 + 3 children, plus the two category rows themselves.
    expect(capacity.guildTotal).toBe(55);
    expect(guildRoom(capacity)).toBe(DISCORD_GUILD_CHANNEL_CAP - 55);
    expect(describeCategoryRoom(capacity, SUPPORT_1)).toBe("50/50 used, 0 free");
  });

  it("reports an unknown category as empty rather than throwing", () => {
    expect(categoryRoom(buildChannelCapacity([]), SUPPORT_2)).toBe(50);
  });
});

describe("picking where a new channel goes", () => {
  it("uses the FIRST category while it has room", () => {
    const capacity = buildChannelCapacity(channels(SUPPORT_1, 49));
    expect(pickCategoryWithRoom([SUPPORT_1, SUPPORT_2], capacity)).toBe(SUPPORT_1);
  });

  it("⛳ THE BUG: rolls to the next category once the first is at 50", () => {
    const capacity = buildChannelCapacity(channels(SUPPORT_1, 50));
    expect(pickCategoryWithRoom([SUPPORT_1, SUPPORT_2], capacity)).toBe(SUPPORT_2);
  });

  it("returns null when every category in the chain is full", () => {
    const capacity = buildChannelCapacity([
      ...channels(SUPPORT_1, 50),
      ...channels(SUPPORT_2, 50),
    ]);
    expect(pickCategoryWithRoom([SUPPORT_1, SUPPORT_2], capacity)).toBeNull();
  });

  it("degrades to the FIRST id when no listing was available", () => {
    expect(pickCategoryWithRoom([SUPPORT_1, SUPPORT_2], null)).toBe(SUPPORT_1);
    expect(pickCategoryWithRoom([], null)).toBeNull();
  });

  it("counts the channels this tick creates, not just the snapshot", () => {
    const capacity = buildChannelCapacity(channels(SUPPORT_1, 48));
    reserveChannelSlot(capacity, SUPPORT_1);
    expect(pickCategoryWithRoom([SUPPORT_1, SUPPORT_2], capacity)).toBe(SUPPORT_1);
    reserveChannelSlot(capacity, SUPPORT_1);
    // 50th slot taken inside the same tick — the next one must roll over.
    expect(pickCategoryWithRoom([SUPPORT_1, SUPPORT_2], capacity)).toBe(SUPPORT_2);
  });
});

describe("Discord's own explanation survives", () => {
  /** Verbatim from the owner's guild, 2026-08-23. */
  const FULL_CATEGORY_BODY = {
    code: 50035,
    message: "Invalid Form Body",
    errors: {
      parent_id: {
        _errors: [
          {
            code: "CHANNEL_PARENT_MAX_CHANNELS",
            message: "Maximum number of channels in category reached (50)",
          },
        ],
      },
    },
  };

  it("⛳ THE BUG: surfaces the NESTED sentence, not just `Invalid Form Body`", () => {
    expect(discordErrorMessage(FULL_CATEGORY_BODY)).toBe(
      "Invalid Form Body: parent_id: Maximum number of channels in category reached (50) (code 50035)",
    );
  });

  it("reads the nested lines on their own", () => {
    expect(discordFieldErrors(FULL_CATEGORY_BODY)).toEqual([
      "parent_id: Maximum number of channels in category reached (50)",
    ]);
  });

  it("is unchanged for a body with no field errors", () => {
    expect(discordErrorMessage({ message: "Missing Access", code: 50001 })).toBe(
      "Missing Access (code 50001)",
    );
    expect(discordFieldErrors({ message: "x" })).toEqual([]);
    expect(discordFieldErrors("<html>")).toEqual([]);
    expect(discordFieldErrors(null)).toEqual([]);
  });

  it("cannot be walked forever by a hostile body", () => {
    let deep: Record<string, unknown> = { _errors: [{ message: "too deep" }] };
    for (let i = 0; i < 20; i++) deep = { nest: deep };
    expect(discordFieldErrors({ errors: deep })).toEqual([]);
  });
});
