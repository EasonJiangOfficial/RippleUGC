/**
 * lib/discord/channel-plan — the payload that decides whether a "private"
 * channel is actually private, and whether an attacker-supplied display name
 * can do anything.
 *
 * These are the tests worth having: getting a permission overwrite wrong does
 * not throw, does not fail a request, and does not log anything. It silently
 * publishes one creator's support channel to the whole server. So the leak
 * shapes are asserted directly, and the "@everyone role id === guild id"
 * quirk — the single easiest thing to get wrong here — has its own case.
 */
import { describe, it, expect } from "vitest";
import {
  sanitizeNameSlug,
  buildChannelName,
  buildPrivateChannelOverwrites,
  buildChannelCreatePayload,
  staffRoleIdsForKind,
  buildWelcomeMessage,
  memberDisplayName,
  MEMBER_ALLOW,
  STAFF_ALLOW,
  BOT_ALLOW,
  EVERYONE_DENY,
  MAX_CHANNEL_NAME_LENGTH,
} from "../channel-plan";
import { CHANNEL_TYPE_GUILD_TEXT } from "../rest";

const GUILD = "111111111111111111";
const MEMBER = "222222222222222222";
const STAFF_A = "333333333333333333";
const STAFF_B = "444444444444444444";
const BOT = "555555555555555555";

describe("permission bits are Discord's documented values", () => {
  it("VIEW_CHANNEL (1<<10) is the bit denied to @everyone", () => {
    expect(EVERYONE_DENY.toString()).toBe("1024");
  });

  it("the member allow mask is view+send+history+attach+embed+react and NOTHING else", () => {
    // 1024 + 2048 + 65536 + 32768 + 16384 + 64
    expect(MEMBER_ALLOW.toString()).toBe("117824");
  });

  it("staff get the member mask PLUS manage-messages (1<<13), and no more", () => {
    expect(STAFF_ALLOW.toString()).toBe("126016");
    expect(STAFF_ALLOW & MEMBER_ALLOW).toBe(MEMBER_ALLOW);
  });

  it("the bot allow mask does not include manage-messages", () => {
    expect((BOT_ALLOW & STAFF_ALLOW).toString()).toBe(BOT_ALLOW.toString());
    expect(BOT_ALLOW.toString()).toBe("84992"); // 1024+2048+65536+16384
  });

  it("no mask grants MANAGE_CHANNELS (1<<4) — nobody may reconfigure the room", () => {
    const MANAGE_CHANNELS = BigInt(16);
    for (const mask of [MEMBER_ALLOW, STAFF_ALLOW, BOT_ALLOW]) {
      expect(mask & MANAGE_CHANNELS).toBe(BigInt(0));
    }
  });
});

describe("buildPrivateChannelOverwrites — the privacy contract", () => {
  const overwrites = buildPrivateChannelOverwrites({
    guildId: GUILD,
    discordUserId: MEMBER,
    staffRoleIds: [STAFF_A, STAFF_B],
    botUserId: BOT,
  });

  it("denies VIEW_CHANNEL to @everyone, whose role id IS the guild id", () => {
    const everyone = overwrites.find((o) => o.id === GUILD);
    expect(everyone).toBeDefined();
    expect(everyone!.type).toBe(0); // role
    expect(everyone!.deny).toBe("1024");
    expect(everyone!.allow).toBe("0");
  });

  it("NOTHING in the payload allows VIEW_CHANNEL to @everyone", () => {
    // The leak shape: an overwrite on the guild id that ALLOWS view undoes the
    // whole thing, and Discord would accept it silently.
    for (const o of overwrites) {
      if (o.id !== GUILD) continue;
      expect(BigInt(o.allow) & BigInt(1024)).toBe(BigInt(0));
    }
  });

  it("allows the member as a MEMBER-type (1) overwrite, not a role", () => {
    const member = overwrites.find((o) => o.id === MEMBER);
    expect(member).toBeDefined();
    expect(member!.type).toBe(1);
    expect(member!.allow).toBe(MEMBER_ALLOW.toString());
    expect(member!.deny).toBe("0");
  });

  it("allows every staff role as a ROLE-type (0) overwrite", () => {
    for (const roleId of [STAFF_A, STAFF_B]) {
      const staff = overwrites.find((o) => o.id === roleId);
      expect(staff).toBeDefined();
      expect(staff!.type).toBe(0);
      expect(staff!.allow).toBe(STAFF_ALLOW.toString());
    }
  });

  it("gives the bot its own overwrite so it can post the welcome message", () => {
    const bot = overwrites.find((o) => o.id === BOT);
    expect(bot).toBeDefined();
    expect(bot!.type).toBe(1);
    expect(bot!.allow).toBe(BOT_ALLOW.toString());
  });

  it("drops a staff role id that equals the guild id — that WOULD be the leak", () => {
    // A misconfigured DISCORD_COMMUNITY_STAFF_ROLE_IDS containing the guild id
    // (a copy/paste of the server id, which is exactly what an operator has in
    // their clipboard) would otherwise emit an ALLOW-view overwrite for
    // @everyone and make every support channel public.
    const withGuildAsStaff = buildPrivateChannelOverwrites({
      guildId: GUILD,
      discordUserId: MEMBER,
      staffRoleIds: [GUILD, STAFF_A],
    });
    const everyoneEntries = withGuildAsStaff.filter((o) => o.id === GUILD);
    expect(everyoneEntries).toHaveLength(1);
    expect(everyoneEntries[0].deny).toBe("1024");
    expect(everyoneEntries[0].allow).toBe("0");
  });

  it("de-duplicates a repeated staff role", () => {
    const dup = buildPrivateChannelOverwrites({
      guildId: GUILD,
      discordUserId: MEMBER,
      staffRoleIds: [STAFF_A, STAFF_A, STAFF_A],
    });
    expect(dup.filter((o) => o.id === STAFF_A)).toHaveLength(1);
  });

  it("never emits a second overwrite for the member, even if listed as staff", () => {
    const odd = buildPrivateChannelOverwrites({
      guildId: GUILD,
      discordUserId: MEMBER,
      staffRoleIds: [MEMBER],
      botUserId: MEMBER,
    });
    expect(odd.filter((o) => o.id === MEMBER)).toHaveLength(1);
  });

  it("works with no bot id configured (the bot still sees it via MANAGE_CHANNELS)", () => {
    const noBot = buildPrivateChannelOverwrites({
      guildId: GUILD,
      discordUserId: MEMBER,
      staffRoleIds: [STAFF_A],
      botUserId: null,
    });
    expect(noBot.map((o) => o.id)).toEqual([GUILD, MEMBER, STAFF_A]);
  });

  it("every allow/deny is a decimal STRING (Discord rejects JSON numbers)", () => {
    for (const o of overwrites) {
      expect(typeof o.allow).toBe("string");
      expect(typeof o.deny).toBe("string");
      expect(o.allow).toMatch(/^\d+$/);
      expect(o.deny).toMatch(/^\d+$/);
    }
  });
});

describe("sanitizeNameSlug — the display name is attacker-controlled", () => {
  it("lowercases and dashes an ordinary name", () => {
    expect(sanitizeNameSlug("Alex Rivera")).toBe("alex-rivera");
  });

  it("strips @everyone markup down to letters", () => {
    expect(sanitizeNameSlug("@everyone")).toBe("everyone");
  });

  it("strips a role-mention payload", () => {
    expect(sanitizeNameSlug("<@&123456789>")).toBe("123456789");
  });

  it("collapses emoji and CJK to a safe slug rather than passing them through", () => {
    expect(sanitizeNameSlug("🔥🔥 fire 🔥🔥")).toBe("fire");
    expect(sanitizeNameSlug("日本語")).toBe("member");
  });

  it("removes RTL-override and zero-width characters (channel-list spoofing)", () => {
    expect(sanitizeNameSlug("ad\u202Emin")).toBe("ad-min");
    expect(sanitizeNameSlug("a\u200Bb")).toBe("a-b");
  });

  it("never returns an empty string — Discord 400s an empty channel name", () => {
    for (const input of ["", "   ", "---", "!!!", "🙂", null, undefined]) {
      expect(sanitizeNameSlug(input as string).length).toBeGreaterThan(0);
    }
  });

  it("never leaves a leading or trailing dash, even after truncation", () => {
    const slug = sanitizeNameSlug("aaaaaaaaaaaaaaaaaaaaaaa bbbbbb", 24);
    expect(slug.startsWith("-")).toBe(false);
    expect(slug.endsWith("-")).toBe(false);
  });

  it("collapses runs of separators to a single dash", () => {
    expect(sanitizeNameSlug("a....b   c")).toBe("a-b-c");
  });

  it("only ever emits [a-z0-9-]", () => {
    const nasty = "Ünïcodé ✨ NAME/../..%00\n\t<script>";
    expect(sanitizeNameSlug(nasty)).toMatch(/^[a-z0-9-]+$/);
  });
});

describe("buildChannelName — collision-safe and within Discord's limits", () => {
  it("prefixes by kind and suffixes with the snowflake tail", () => {
    expect(buildChannelName("support", "Alex Rivera", MEMBER)).toBe("support-alex-rivera-2222");
    expect(buildChannelName("editing", "Alex Rivera", MEMBER)).toBe("editing-alex-rivera-2222");
  });

  it("distinguishes two members with the SAME display name", () => {
    const a = buildChannelName("support", "Alex", "222222222222220001");
    const b = buildChannelName("support", "Alex", "222222222222229999");
    expect(a).not.toBe(b);
  });

  it("stays within Discord's 100-character channel-name limit on a hostile name", () => {
    const huge = "x".repeat(500);
    for (const kind of ["support", "editing"] as const) {
      const name = buildChannelName(kind, huge, MEMBER);
      expect(name.length).toBeLessThanOrEqual(MAX_CHANNEL_NAME_LENGTH);
      expect(name).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it("produces a usable name when the display name sanitises to nothing", () => {
    expect(buildChannelName("support", "🙂🙂🙂", MEMBER)).toBe("support-member-2222");
  });
});

describe("memberDisplayName — most specific name wins", () => {
  it("prefers the guild nickname", () => {
    expect(
      memberDisplayName({ nick: "Nick", user: { global_name: "Global", username: "uname" } }),
    ).toBe("Nick");
  });
  it("falls back to global_name, then username", () => {
    expect(memberDisplayName({ user: { global_name: "Global", username: "uname" } })).toBe("Global");
    expect(memberDisplayName({ user: { username: "uname" } })).toBe("uname");
  });
  it("returns null when the member has no name at all", () => {
    expect(memberDisplayName({})).toBeNull();
  });
});

describe("buildChannelCreatePayload", () => {
  const base = {
    guildId: GUILD,
    discordUserId: MEMBER,
    displayName: "Alex Rivera",
    staffRoleIds: [STAFF_A],
    botUserId: BOT,
  };

  it("creates a guild TEXT channel with the private overwrites attached", () => {
    const payload = buildChannelCreatePayload({ ...base, kind: "support" });
    expect(payload.type).toBe(CHANNEL_TYPE_GUILD_TEXT);
    expect(payload.name).toBe("support-alex-rivera-2222");
    expect(payload.permission_overwrites.find((o) => o.id === GUILD)!.deny).toBe("1024");
  });

  it("OMITS parent_id entirely when no category is configured", () => {
    // `parent_id: null` is NOT the same as omitting it to Discord.
    const payload = buildChannelCreatePayload({ ...base, kind: "support", categoryId: null });
    expect("parent_id" in payload).toBe(false);
  });

  it("sets parent_id when a category IS configured", () => {
    const payload = buildChannelCreatePayload({
      ...base,
      kind: "editing",
      categoryId: "666666666666666666",
    });
    expect(payload.parent_id).toBe("666666666666666666");
  });

  it("gives support and editing different names but the same privacy", () => {
    const s = buildChannelCreatePayload({ ...base, kind: "support" });
    const e = buildChannelCreatePayload({ ...base, kind: "editing" });
    expect(s.name).not.toBe(e.name);
    expect(s.permission_overwrites).toEqual(e.permission_overwrites);
  });
});

/**
 * Owner, 2026-08-24: "for the editor chats add a role that can access all of
 * them which is the editor role". The leak shape to guard is the SUPPORT
 * channel — an editor reading every creator's billing and payout thread is the
 * side effect nobody asked for — so both halves are asserted, not just the one
 * that was asked for.
 */
describe("the editor role reads every CREATOR's editing channel, and nothing else", () => {
  const EDITOR_ROLE = "777777777777777777";

  it("adds the editor role to a CREATOR's editing channel", () => {
    expect(staffRoleIdsForKind("editing", [STAFF_A], EDITOR_ROLE, false)).toEqual([
      STAFF_A,
      EDITOR_ROLE,
    ]);
  });

  it("NEVER adds it to a RIPPLE EDITOR's OWN editing channel — that is their room with the admins", () => {
    // Owner: "theres 2 different types of editing channels the creator chanell
    // editors can see and the chanel specifically for the editor and admins".
    // Both are kind "editing", so the MEMBER is the only thing that separates
    // them. Getting this wrong lets every editor read every other editor's
    // private admin conversation.
    expect(staffRoleIdsForKind("editing", [STAFF_A], EDITOR_ROLE, true)).toEqual([STAFF_A]);
  });

  it("NEVER adds it to the support kind, for a creator or an editor", () => {
    expect(staffRoleIdsForKind("support", [STAFF_A], EDITOR_ROLE, false)).toEqual([STAFF_A]);
    expect(staffRoleIdsForKind("support", [STAFF_A], EDITOR_ROLE, true)).toEqual([STAFF_A]);
  });

  it("is a no-op when no editor role is configured — it never guesses a snowflake", () => {
    expect(staffRoleIdsForKind("editing", [STAFF_A], null)).toEqual([STAFF_A]);
    expect(staffRoleIdsForKind("editing", [STAFF_A], undefined)).toEqual([STAFF_A]);
    expect(staffRoleIdsForKind("editing", [STAFF_A], "")).toEqual([STAFF_A]);
  });

  it("does not duplicate a role already in the staff list", () => {
    expect(staffRoleIdsForKind("editing", [STAFF_A, EDITOR_ROLE], EDITOR_ROLE)).toEqual([
      STAFF_A,
      EDITOR_ROLE,
    ]);
  });

  it("cannot undo the @everyone deny, even if the editor role IS the guild id", () => {
    // The operator's clipboard hazard again: DISCORD_EDITOR_ROLE_ID set to the
    // server id would be an ALLOW-view overwrite for @everyone and make every
    // editing channel public. The de-dup in buildPrivateChannelOverwrites is
    // what stops it, and it must keep stopping it now that a second source
    // feeds that list.
    const payload = buildChannelCreatePayload({
      kind: "editing",
      guildId: GUILD,
      discordUserId: MEMBER,
      displayName: "Alex",
      staffRoleIds: [STAFF_A],
      editorRoleId: GUILD,
    });
    const everyone = payload.permission_overwrites.filter((o) => o.id === GUILD);
    expect(everyone).toHaveLength(1);
    expect(everyone[0].deny).toBe(EVERYONE_DENY.toString());
    expect(everyone[0].allow).toBe("0");
  });

  it("keeps a Ripple editor's OWN editing payload free of the editor role", () => {
    const base = {
      guildId: GUILD,
      discordUserId: MEMBER,
      displayName: "Sam the editor",
      staffRoleIds: [STAFF_A],
      botUserId: BOT,
      editorRoleId: EDITOR_ROLE,
      kind: "editing" as const,
    };
    const creators = buildChannelCreatePayload({ ...base, isRippleEditor: false });
    const editors = buildChannelCreatePayload({ ...base, isRippleEditor: true });

    expect(creators.permission_overwrites.map((o) => o.id)).toContain(EDITOR_ROLE);
    expect(editors.permission_overwrites.map((o) => o.id)).not.toContain(EDITOR_ROLE);
    // The editor still reads their own room, and it is still private.
    expect(editors.permission_overwrites.find((o) => o.id === MEMBER)!.allow).toBe(
      MEMBER_ALLOW.toString(),
    );
    expect(editors.permission_overwrites.find((o) => o.id === GUILD)!.deny).toBe(
      EVERYONE_DENY.toString(),
    );
  });

  it("puts the editor role on the editing payload and NOT on the support payload", () => {
    const base = {
      guildId: GUILD,
      discordUserId: MEMBER,
      displayName: "Alex Rivera",
      staffRoleIds: [STAFF_A],
      botUserId: BOT,
      editorRoleId: EDITOR_ROLE,
    };
    const editing = buildChannelCreatePayload({ ...base, kind: "editing" });
    const support = buildChannelCreatePayload({ ...base, kind: "support" });

    const editorOverwrite = editing.permission_overwrites.find((o) => o.id === EDITOR_ROLE);
    expect(editorOverwrite).toBeDefined();
    expect(editorOverwrite!.type).toBe(0); // a ROLE, not a member
    expect(editorOverwrite!.allow).toBe(STAFF_ALLOW.toString());

    expect(support.permission_overwrites.map((o) => o.id)).not.toContain(EDITOR_ROLE);
    // And the deny that makes both private is untouched on either.
    for (const p of [editing, support]) {
      expect(p.permission_overwrites.find((o) => o.id === GUILD)!.deny).toBe(
        EVERYONE_DENY.toString(),
      );
    }
  });
});

describe("buildWelcomeMessage", () => {
  it("pings the member by ID, never by their (attacker-controlled) name", () => {
    const msg = buildWelcomeMessage("support", MEMBER);
    expect(msg).toContain(`<@${MEMBER}>`);
    expect(msg).not.toContain("@everyone");
    expect(msg).not.toContain("@here");
  });

  it("says which of the two channels the member is in", () => {
    expect(buildWelcomeMessage("support", MEMBER)).toContain("support channel");
    expect(buildWelcomeMessage("editing", MEMBER)).toContain("editing channel");
  });
});
