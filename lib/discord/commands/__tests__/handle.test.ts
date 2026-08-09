/**
 * lib/discord/commands/handle — the slash-command dispatcher.
 *
 * The behaviours the owner asked to be able to rely on:
 *   · an UNLINKED Discord user gets a polite ephemeral reply CARRYING THE LINK
 *     URL — never a silent failure, never a guess at who they are;
 *   · an unknown or ambiguous creator NEVER writes anything;
 *   · /remind writes CreatorReminder against the sibling lane's model, stamped
 *     with the REAL manager's userId (the audience), never the org id;
 *   · /note APPENDS a ProgressLogEntry — an INSERT, so two managers typing at
 *     once cannot lose one another's note — and says so about visibility;
 *   · every reply, success or failure, is EPHEMERAL.
 * Prisma and the roster resolver are mocked; the reply text is asserted because
 * it is the entire user interface of this feature.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const reminderCount = vi.fn();
const reminderCreate = vi.fn();
const progressCreate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    creatorReminder: {
      count: (...a: unknown[]) => reminderCount(...a),
      create: (...a: unknown[]) => reminderCreate(...a),
    },
    progressLogEntry: { create: (...a: unknown[]) => progressCreate(...a) },
  },
}));

const resolveDiscordActor = vi.fn();
const resolveTargetCreator = vi.fn();
const searchRosterCreators = vi.fn();

vi.mock("../roster", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../roster")>();
  return {
    ...actual,
    resolveDiscordActor: (...a: unknown[]) => resolveDiscordActor(...a),
    resolveTargetCreator: (...a: unknown[]) => resolveTargetCreator(...a),
    searchRosterCreators: (...a: unknown[]) => searchRosterCreators(...a),
  };
});

const resolveCreatorFromChannel = vi.fn();
vi.mock("../channel-map", () => ({
  resolveCreatorFromChannel: (...a: unknown[]) => resolveCreatorFromChannel(...a),
}));

import {
  handleDiscordCommand,
  handleDiscordAutocomplete,
  discordLinkUrl,
} from "../handle";
import { encodeTargetValue } from "../roster";
import { MAX_LIVE_REMINDERS_PER_CREATOR } from "@/lib/org/creator-reminders";
import {
  DISCORD_RESPONSE_MESSAGE,
  DISCORD_RESPONSE_AUTOCOMPLETE_RESULT,
  DISCORD_FLAG_EPHEMERAL,
} from "@/lib/messaging/discord";

const SNOWFLAKE = "123456789012345678";
const BRAND_ORG = { orgId: "org-brand", orgName: "Acme", orgKind: "brand" as const };
const COMM_ORG = { orgId: "org-comm", orgName: "Skool", orgKind: "community" as const };

const ACTOR = { userId: "user-mgr", userName: "Manager", orgs: [BRAND_ORG] };
const MULTI_ACTOR = {
  userId: "user-mgr",
  userName: "Manager",
  orgs: [BRAND_ORG, COMM_ORG],
};

const TARGET = {
  membershipId: "mem-1",
  creatorId: "cre-1",
  creatorName: "Sam Smith",
  org: BRAND_ORG,
};

function command(name: string, options: Record<string, string>) {
  return {
    type: 2,
    data: {
      name,
      options: Object.entries(options).map(([k, v]) => ({
        name: k,
        type: 3,
        value: v,
      })),
    },
    member: { user: { id: SNOWFLAKE } },
    channel_id: "chan-1",
    guild_id: "guild-1",
  };
}

function content(res: { data?: Record<string, unknown> }): string {
  return (res.data?.content as string) ?? "";
}

beforeEach(() => {
  reminderCount.mockReset().mockResolvedValue(0);
  reminderCreate.mockReset().mockResolvedValue({ id: "rem-1" });
  progressCreate.mockReset().mockResolvedValue({ id: "log-1" });
  resolveDiscordActor.mockReset().mockResolvedValue(ACTOR);
  resolveTargetCreator.mockReset().mockResolvedValue({ kind: "ok", target: TARGET });
  searchRosterCreators.mockReset().mockResolvedValue([]);
  resolveCreatorFromChannel.mockReset().mockResolvedValue({ kind: "none" });
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
});

describe("identity — the unlinked user", () => {
  it("replies ephemerally WITH the link URL and writes nothing", async () => {
    resolveDiscordActor.mockResolvedValueOnce(null);
    const res = await handleDiscordCommand(
      command("note", { creator: "x", text: "hi" }),
    );
    expect(res.type).toBe(DISCORD_RESPONSE_MESSAGE);
    expect(res.data?.flags).toBe(DISCORD_FLAG_EPHEMERAL);
    expect(content(res)).toContain(discordLinkUrl());
    expect(content(res)).toContain("/api/oauth/discord/link");
    expect(content(res)).toMatch(/don't know who you are/i);
    expect(progressCreate).not.toHaveBeenCalled();
    expect(reminderCreate).not.toHaveBeenCalled();
  });

  it("refuses when the payload carries no plausible snowflake at all", async () => {
    const res = await handleDiscordCommand({
      type: 2,
      data: { name: "note", options: [{ name: "creator", value: "x" }] },
    });
    expect(content(res)).toContain(discordLinkUrl());
    // It never even asked the database who "nobody" is.
    expect(resolveDiscordActor).not.toHaveBeenCalled();
  });

  it("does NOT fall back to the Discord username as an identity", async () => {
    resolveDiscordActor.mockResolvedValueOnce(null);
    const res = await handleDiscordCommand({
      ...command("note", { creator: "x", text: "hi" }),
      member: { user: { id: SNOWFLAKE, username: "sam", global_name: "Sam" } },
    });
    expect(content(res)).toContain(discordLinkUrl());
    expect(progressCreate).not.toHaveBeenCalled();
  });

  it("a linked user with NO org authority is told so, and writes nothing", async () => {
    resolveDiscordActor.mockResolvedValueOnce({ ...ACTOR, orgs: [] });
    const res = await handleDiscordCommand(
      command("remind", { creator: "x", when: "today", what: "call" }),
    );
    expect(content(res)).toMatch(/owner or manager/i);
    expect(reminderCreate).not.toHaveBeenCalled();
  });
});

describe("/remind", () => {
  it("writes a CreatorReminder stamped with the MANAGER's userId, not the org's", async () => {
    const res = await handleDiscordCommand(
      command("remind", {
        creator: encodeTargetValue("org-brand", "cre-1"),
        when: "2026-08-14",
        what: "  chase the missed call  ",
      }),
    );
    expect(reminderCreate).toHaveBeenCalledTimes(1);
    expect(reminderCreate.mock.calls[0][0].data).toEqual({
      membershipId: "mem-1",
      dueOn: "2026-08-14",
      body: "chase the missed call",
      // The AUDIENCE column: a reminder fires at whoever set it.
      createdByUserId: "user-mgr",
    });
    expect(reminderCreate.mock.calls[0][0].data.createdByUserId).not.toBe(
      "org-brand",
    );
    expect(res.data?.flags).toBe(DISCORD_FLAG_EPHEMERAL);
  });

  it("ECHOES the resolved absolute date, so an off-by-one is visible at once", async () => {
    const res = await handleDiscordCommand(
      command("remind", { creator: "sam", when: "2026-08-14", what: "call" }),
    );
    expect(content(res)).toContain("2026-08-14");
    expect(content(res)).toContain("Sam Smith");
    expect(content(res)).toMatch(/only you/i);
  });

  it("resolves a relative phrase and echoes the ABSOLUTE date it became", async () => {
    const res = await handleDiscordCommand(
      command("remind", { creator: "sam", when: "tomorrow", what: "call" }),
    );
    const dueOn = reminderCreate.mock.calls[0][0].data.dueOn as string;
    expect(dueOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(content(res)).toContain(dueOn);
  });

  it("rejects an unreadable date BEFORE touching the roster or the DB", async () => {
    const res = await handleDiscordCommand(
      command("remind", { creator: "sam", when: "whenever", what: "call" }),
    );
    expect(content(res)).toMatch(/couldn't read/i);
    expect(resolveTargetCreator).not.toHaveBeenCalled();
    expect(reminderCreate).not.toHaveBeenCalled();
  });

  it("rejects an over-long body with the SAME cap the web route uses", async () => {
    const res = await handleDiscordCommand(
      command("remind", {
        creator: "sam",
        when: "today",
        what: "x".repeat(2001),
      }),
    );
    expect(content(res)).toMatch(/at most 2000 characters/i);
    expect(reminderCreate).not.toHaveBeenCalled();
  });

  it("enforces the live-reminder cap over MY OWN rows for THIS creator", async () => {
    reminderCount.mockResolvedValueOnce(MAX_LIVE_REMINDERS_PER_CREATOR);
    const res = await handleDiscordCommand(
      command("remind", { creator: "sam", when: "today", what: "call" }),
    );
    expect(reminderCount.mock.calls[0][0].where).toEqual({
      membershipId: "mem-1",
      createdByUserId: "user-mgr",
      doneAt: null,
    });
    expect(content(res)).toContain(String(MAX_LIVE_REMINDERS_PER_CREATOR));
    expect(reminderCreate).not.toHaveBeenCalled();
  });

  it("names the org only when the manager holds more than one", async () => {
    const single = await handleDiscordCommand(
      command("remind", { creator: "sam", when: "today", what: "call" }),
    );
    expect(content(single)).not.toContain("Acme");

    resolveDiscordActor.mockResolvedValueOnce(MULTI_ACTOR);
    const multi = await handleDiscordCommand(
      command("remind", { creator: "sam", when: "today", what: "call" }),
    );
    expect(content(multi)).toContain("Acme");
  });

  it("asks for the creator when neither the option NOR the channel supplies one", async () => {
    const res = await handleDiscordCommand(
      command("remind", { when: "today", what: "call" }),
    );
    expect(content(res)).toContain("creator:");
    expect(content(res)).toMatch(/haven't saved anything/i);
    expect(reminderCreate).not.toHaveBeenCalled();
  });
});

describe("/note", () => {
  it("APPENDS a LEADER ProgressLogEntry (an INSERT — no read-modify-write race)", async () => {
    await handleDiscordCommand(
      command("note", { creator: "sam", text: "  seemed flat on the call  " }),
    );
    expect(progressCreate).toHaveBeenCalledTimes(1);
    const data = progressCreate.mock.calls[0][0].data;
    expect(data.brandId).toBe("org-brand");
    expect(data.creatorId).toBe("cre-1");
    expect(data.authorRole).toBe("LEADER");
    // The REAL person, never org.brandId — the timeline shows the author.
    expect(data.authorUserId).toBe("user-mgr");
    expect(data.body).toBe("seemed flat on the call");
    expect(data.entryDate).toBeInstanceOf(Date);
  });

  it("never overwrites BrandMembership.trackerNotes", async () => {
    // The single-column alternative loses whichever of two concurrent notes
    // finishes second. Nothing in this path may write it.
    await handleDiscordCommand(command("note", { creator: "sam", text: "hi" }));
    const written = JSON.stringify(progressCreate.mock.calls[0][0]);
    expect(written).not.toContain("trackerNotes");
  });

  it("stamps entryDate at UTC midnight (a chat command never backdates)", async () => {
    await handleDiscordCommand(command("note", { creator: "sam", text: "hi" }));
    const d = progressCreate.mock.calls[0][0].data.entryDate as Date;
    expect(d.getUTCHours()).toBe(0);
    expect(d.getUTCMinutes()).toBe(0);
    expect(d.getUTCSeconds()).toBe(0);
    expect(d.getUTCMilliseconds()).toBe(0);
  });

  it("*** writes visibility=PRIVATE — the student must never see it ***", async () => {
    await handleDiscordCommand(command("note", { creator: "sam", text: "hi" }));
    expect(progressCreate.mock.calls[0][0].data.visibility).toBe("PRIVATE");
  });

  it("SAYS it is private, and names who CAN see it, at write time", async () => {
    // A private entry is STAFF-visible, not author-only — a different promise
    // from a reminder's "only you". The copy has to be exact or someone writes
    // something here believing no colleague will read it.
    const res = await handleDiscordCommand(
      command("note", { creator: "sam", text: "hi" }),
    );
    expect(content(res)).toMatch(/^Private note added/);
    expect(content(res)).toMatch(/you and your team can see it/i);
    expect(content(res)).toContain("Sam Smith cannot");
    // And it must NOT still promise the opposite.
    expect(content(res)).not.toMatch(/they can see it/i);
    expect(res.data?.flags).toBe(DISCORD_FLAG_EPHEMERAL);
  });

  it("rejects an empty body", async () => {
    const res = await handleDiscordCommand(command("note", { creator: "sam" }));
    expect(content(res)).toMatch(/can't be empty/i);
    expect(progressCreate).not.toHaveBeenCalled();
  });

  it("stores free text VERBATIM — it does not strip angle brackets", async () => {
    // Sanitising here would mangle "ask about <brand> deal"; escaping is React's
    // job at render time.
    await handleDiscordCommand(
      command("note", { creator: "sam", text: "ask about <brand> deal & pay" }),
    );
    expect(progressCreate.mock.calls[0][0].data.body).toBe(
      "ask about <brand> deal & pay",
    );
  });
});

describe("creator resolution failures NEVER write", () => {
  it("unknown creator → a named reply, no write", async () => {
    resolveTargetCreator.mockResolvedValue({ kind: "none" });
    for (const cmd of [
      command("remind", { creator: "ghost", when: "today", what: "x" }),
      command("note", { creator: "ghost", text: "x" }),
    ]) {
      const res = await handleDiscordCommand(cmd);
      expect(content(res)).toContain("ghost");
      expect(content(res)).toMatch(/haven't saved anything/i);
    }
    expect(reminderCreate).not.toHaveBeenCalled();
    expect(progressCreate).not.toHaveBeenCalled();
  });

  it("ambiguous creator → lists the candidates, no write", async () => {
    resolveTargetCreator.mockResolvedValue({
      kind: "ambiguous",
      candidates: [
        { ...TARGET, creatorId: "c1", creatorName: "Sam Smith" },
        { ...TARGET, creatorId: "c2", creatorName: "Sam Jones", org: COMM_ORG },
      ],
    });
    const res = await handleDiscordCommand(
      command("note", { creator: "sam", text: "x" }),
    );
    expect(content(res)).toContain("Sam Smith");
    expect(content(res)).toContain("Sam Jones");
    expect(content(res)).toContain("Skool");
    expect(progressCreate).not.toHaveBeenCalled();
  });

  it("an unnamed member still gets a label instead of a blank", async () => {
    resolveTargetCreator.mockResolvedValue({
      kind: "ok",
      target: { ...TARGET, creatorName: null },
    });
    const res = await handleDiscordCommand(
      command("note", { creator: "sam", text: "x" }),
    );
    expect(content(res)).toContain("that member");
  });
});

describe("channel-inferred creator (owner: \"depending on the discord channel im in\")", () => {
  const CHANNEL_TARGET = {
    membershipId: "mem-9",
    creatorId: "cre-9",
    creatorName: "Channel Kid",
    org: BRAND_ORG,
  };

  it("infers the creator from the channel when `creator:` is omitted", async () => {
    resolveCreatorFromChannel.mockResolvedValueOnce({
      kind: "ok",
      target: CHANNEL_TARGET,
    });
    await handleDiscordCommand(command("note", { text: "seemed flat" }));
    // The channel + guild off the interaction are what it resolves from —
    // the same fields the approval path already threads, no new plumbing.
    expect(resolveCreatorFromChannel).toHaveBeenCalledWith(
      ACTOR,
      "chan-1",
      "guild-1",
    );
    expect(progressCreate.mock.calls[0][0].data.creatorId).toBe("cre-9");
  });

  it("*** an explicit creator: ALWAYS WINS over the channel ***", async () => {
    // You are often standing in one student's channel talking about another.
    resolveCreatorFromChannel.mockResolvedValue({
      kind: "ok",
      target: CHANNEL_TARGET,
    });
    await handleDiscordCommand(command("note", { creator: "sam", text: "x" }));
    expect(progressCreate.mock.calls[0][0].data.creatorId).toBe("cre-1");
    // …and the channel is not even consulted.
    expect(resolveCreatorFromChannel).not.toHaveBeenCalled();
  });

  it("NAMES the inferred creator and flags that it came from the channel", async () => {
    // A silent inference is how a private note lands on the wrong student.
    resolveCreatorFromChannel.mockResolvedValueOnce({
      kind: "ok",
      target: CHANNEL_TARGET,
    });
    const res = await handleDiscordCommand(command("note", { text: "hi" }));
    expect(content(res)).toContain("Channel Kid");
    expect(content(res)).toMatch(/from this channel/i);
  });

  it("does NOT claim 'from this channel' when the creator was typed", async () => {
    const res = await handleDiscordCommand(
      command("note", { creator: "sam", text: "hi" }),
    );
    expect(content(res)).not.toMatch(/from this channel/i);
  });

  it("/remind infers from the channel too", async () => {
    resolveCreatorFromChannel.mockResolvedValueOnce({
      kind: "ok",
      target: CHANNEL_TARGET,
    });
    const res = await handleDiscordCommand(
      command("remind", { when: "2026-08-14", what: "call them" }),
    );
    expect(reminderCreate.mock.calls[0][0].data.membershipId).toBe("mem-9");
    expect(content(res)).toContain("Channel Kid");
    expect(content(res)).toMatch(/from this channel/i);
  });

  it("an UNMAPPED channel with no creator: writes NOTHING and says so", async () => {
    resolveCreatorFromChannel.mockResolvedValue({ kind: "none" });
    for (const cmd of [
      command("note", { text: "x" }),
      command("remind", { when: "today", what: "x" }),
    ]) {
      const res = await handleDiscordCommand(cmd);
      expect(content(res)).toMatch(/isn't linked to anyone/i);
      expect(content(res)).toMatch(/haven't saved anything/i);
    }
    expect(progressCreate).not.toHaveBeenCalled();
    expect(reminderCreate).not.toHaveBeenCalled();
  });

  it("a channel mapped to SEVERAL creators refuses to guess", async () => {
    // The mapping's unique key is (messaging, creator), NOT channelId — so a
    // multi-row answer is a real possibility, not a hypothetical.
    resolveCreatorFromChannel.mockResolvedValueOnce({
      kind: "ambiguous",
      candidates: [
        CHANNEL_TARGET,
        { ...CHANNEL_TARGET, creatorId: "cre-10", creatorName: "Other Kid" },
      ],
    });
    const res = await handleDiscordCommand(command("note", { text: "x" }));
    expect(content(res)).toContain("Channel Kid");
    expect(content(res)).toContain("Other Kid");
    expect(content(res)).toMatch(/won't guess/i);
    expect(progressCreate).not.toHaveBeenCalled();
  });

  it("identity is still required — an unlinked user never reaches the channel lookup", async () => {
    resolveDiscordActor.mockResolvedValueOnce(null);
    const res = await handleDiscordCommand(command("note", { text: "x" }));
    expect(content(res)).toContain(discordLinkUrl());
    expect(resolveCreatorFromChannel).not.toHaveBeenCalled();
  });

  it("the body is still validated BEFORE any channel lookup", async () => {
    const res = await handleDiscordCommand(command("note", { text: "   " }));
    expect(content(res)).toMatch(/can't be empty/i);
    expect(resolveCreatorFromChannel).not.toHaveBeenCalled();
  });
});

describe("unknown commands", () => {
  it("answers rather than ignoring (drift between code and registration)", async () => {
    const res = await handleDiscordCommand(command("publish", { creator: "x" }));
    expect(content(res)).toMatch(/don't know that command/i);
    expect(res.data?.flags).toBe(DISCORD_FLAG_EPHEMERAL);
  });

  it("checks the command name BEFORE resolving identity", async () => {
    await handleDiscordCommand(command("publish", {}));
    expect(resolveDiscordActor).not.toHaveBeenCalled();
  });
});

describe("autocomplete", () => {
  function ac(query: string, optionName = "creator") {
    return {
      type: 4,
      data: {
        name: "remind",
        options: [{ name: optionName, type: 3, value: query, focused: true }],
      },
      member: { user: { id: SNOWFLAKE } },
    };
  }

  it("returns roster choices whose VALUE is the org:creator pair", async () => {
    searchRosterCreators.mockResolvedValueOnce([TARGET]);
    const res = await handleDiscordAutocomplete(ac("sa"));
    expect(res.type).toBe(DISCORD_RESPONSE_AUTOCOMPLETE_RESULT);
    expect(res.data?.choices).toEqual([
      { name: "Sam Smith", value: encodeTargetValue("org-brand", "cre-1") },
    ]);
  });

  it("labels the ORG in the choice when the manager holds several", async () => {
    resolveDiscordActor.mockResolvedValueOnce(MULTI_ACTOR);
    searchRosterCreators.mockResolvedValueOnce([TARGET]);
    const res = await handleDiscordAutocomplete(ac("sa"));
    const [choice] = res.data?.choices as Array<{ name: string }>;
    expect(choice.name).toBe("Sam Smith — Acme");
  });

  it("asks for at most 25 rows — Discord rejects a longer list outright", async () => {
    searchRosterCreators.mockResolvedValueOnce([]);
    await handleDiscordAutocomplete(ac(""));
    expect(searchRosterCreators.mock.calls[0][2]).toBe(25);
  });

  it("an UNLINKED user gets an explanatory row, never an empty box", async () => {
    resolveDiscordActor.mockResolvedValueOnce(null);
    const res = await handleDiscordAutocomplete(ac("sa"));
    const choices = res.data?.choices as Array<{ name: string; value: string }>;
    expect(choices).toHaveLength(1);
    expect(choices[0].name).toMatch(/link your ripple account/i);
    // Selecting it lands on the command path, which gives the real link URL.
    expect(choices[0].value).toBe("sa");
  });

  it("a no-match query says so instead of returning nothing", async () => {
    searchRosterCreators.mockResolvedValueOnce([]);
    const choices = (await handleDiscordAutocomplete(ac("zzz"))).data
      ?.choices as Array<{ name: string }>;
    expect(choices).toHaveLength(1);
    expect(choices[0].name).toMatch(/no one on your roster/i);
  });

  it("a manager with no orgs is told so", async () => {
    resolveDiscordActor.mockResolvedValueOnce({ ...ACTOR, orgs: [] });
    const choices = (await handleDiscordAutocomplete(ac("s"))).data
      ?.choices as Array<{ name: string }>;
    expect(choices[0].name).toMatch(/no brand or community roster/i);
  });

  it("returns an empty list for a non-creator option and hits no DB", async () => {
    const res = await handleDiscordAutocomplete(ac("x", "what"));
    expect(res.data?.choices).toEqual([]);
    expect(resolveDiscordActor).not.toHaveBeenCalled();
  });

  it("returns an empty list when nothing is focused", async () => {
    const res = await handleDiscordAutocomplete({ type: 4, data: { options: [] } });
    expect(res.data?.choices).toEqual([]);
  });

  it("never returns a choice value longer than Discord's 100-char cap", async () => {
    searchRosterCreators.mockResolvedValueOnce([
      { ...TARGET, org: { ...BRAND_ORG, orgId: "o".repeat(80) }, creatorId: "c".repeat(80) },
    ]);
    const choices = (await handleDiscordAutocomplete(ac("s"))).data
      ?.choices as Array<{ value: string }>;
    expect(choices[0].value.length).toBeLessThanOrEqual(100);
  });
});
