/**
 * lib/discord/commands/definitions — the registered slash-command surface.
 *
 * TWO classes of assertion, both of which catch failures that are otherwise
 * invisible until a human runs the registration script against live Discord:
 *
 *  1. DISCORD'S OWN VALIDATION RULES. A name with a capital letter, a
 *     description over 100 chars, or an option list over 25 makes the bulk PUT
 *     400 and register NOTHING — the owner sees "it didn't work" with no clue
 *     which command was at fault. These are cheap to check here.
 *
 *  2. REGISTRATION ↔ HANDLER AGREEMENT, derived from the definitions array
 *     rather than hardcoded. Every command we register must be one the
 *     dispatcher answers, and every autocompleted option must be one the
 *     autocomplete handler recognises. A command registered under a name the
 *     handler does not switch on fails SILENTLY in production (the user gets
 *     "I don't know that command" and nothing is written), which is exactly the
 *     drift this guard exists to make loud. Adding a third command to the array
 *     without teaching the dispatcher about it fails this test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    creatorReminder: { count: vi.fn(), create: vi.fn() },
    progressLogEntry: { create: vi.fn() },
  },
}));

// /trending (U8) checks the platform kill switch as its FIRST statement,
// before touching prisma or Redis at all — mocking it `false` here is
// enough for the registration↔handler agreement test below to reach a real
// reply without needing to also stub discordTrendingFeedConfig/Redis, which
// are that command's own concern (see trending-command.test.ts).
vi.mock("@/lib/site-settings", () => ({
  getTrendingDropsEnabled: vi.fn().mockResolvedValue(false),
}));

const resolveDiscordActor = vi.fn();
const searchRosterCreators = vi.fn();
vi.mock("../roster", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../roster")>();
  return {
    ...actual,
    resolveDiscordActor: (...a: unknown[]) => resolveDiscordActor(...a),
    resolveTargetCreator: vi.fn().mockResolvedValue({ kind: "none" }),
    searchRosterCreators: (...a: unknown[]) => searchRosterCreators(...a),
  };
});

import {
  DISCORD_COMMAND_DEFINITIONS,
  APPLICATION_COMMAND_TYPE_CHAT_INPUT,
  COMMAND_OPTION_TYPE_STRING,
  CREATOR_OPTION,
  REMIND_COMMAND_NAME,
  NOTE_COMMAND_NAME,
  GOAL_COMMAND_NAME,
  GOAL_OPTION,
  DEADLINE_OPTION,
  WHEN_OPTION,
  WHAT_OPTION,
  TEXT_OPTION,
} from "../definitions";

/** The roster-style commands — the only ones the creator-option contract
 *  below applies to. `/trending` (U8) is deliberately NOT one: it targets a
 *  CHANNEL, not a roster creator, and takes no options at all (plan §8.3). */
const ROSTER_COMMAND_NAMES: readonly string[] = [REMIND_COMMAND_NAME, NOTE_COMMAND_NAME, GOAL_COMMAND_NAME];
import { handleDiscordCommand, handleDiscordAutocomplete } from "../handle";

const SNOWFLAKE = "123456789012345678";

beforeEach(() => {
  resolveDiscordActor
    .mockReset()
    .mockResolvedValue({ userId: "u", userName: "M", orgs: [] });
  searchRosterCreators.mockReset().mockResolvedValue([]);
});

describe("Discord's own registration rules", () => {
  it("registers at least one command", () => {
    expect(DISCORD_COMMAND_DEFINITIONS.length).toBeGreaterThan(0);
  });

  it.each(DISCORD_COMMAND_DEFINITIONS.map((d) => [d.name, d] as const))(
    "/%s satisfies Discord's command constraints",
    (_name, def) => {
      // Discord: 1-32 chars, lowercase, no spaces.
      expect(def.name).toMatch(/^[-_a-z0-9]{1,32}$/);
      expect(def.description.length).toBeGreaterThan(0);
      expect(def.description.length).toBeLessThanOrEqual(100);
      expect(def.type).toBe(APPLICATION_COMMAND_TYPE_CHAT_INPUT);
      expect(def.options.length).toBeLessThanOrEqual(25);
    },
  );

  it.each(
    DISCORD_COMMAND_DEFINITIONS.flatMap((d) =>
      d.options.map((o) => [`${d.name}.${o.name}`, o] as const),
    ),
  )("option %s satisfies Discord's option constraints", (_label, opt) => {
    expect(opt.name).toMatch(/^[-_a-z0-9]{1,32}$/);
    expect(opt.description.length).toBeGreaterThan(0);
    expect(opt.description.length).toBeLessThanOrEqual(100);
    // Every option this feature registers is a STRING — the parsers refuse to
    // coerce anything else, so a non-string option would silently read as absent.
    expect(opt.type).toBe(COMMAND_OPTION_TYPE_STRING);
    if (opt.max_length !== undefined) {
      expect(opt.max_length).toBeGreaterThan(0);
      expect(opt.max_length).toBeLessThanOrEqual(6000);
    }
  });

  it("puts required options before optional ones (Discord rejects otherwise)", () => {
    for (const def of DISCORD_COMMAND_DEFINITIONS) {
      const firstOptional = def.options.findIndex((o) => !o.required);
      if (firstOptional === -1) continue;
      expect(
        def.options.slice(firstOptional).every((o) => !o.required),
        `/${def.name} has a required option after an optional one`,
      ).toBe(true);
    }
  });

  it("declares no duplicate command or option names", () => {
    const names = DISCORD_COMMAND_DEFINITIONS.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    for (const def of DISCORD_COMMAND_DEFINITIONS) {
      const opts = def.options.map((o) => o.name);
      expect(new Set(opts).size, `/${def.name}`).toBe(opts.length);
    }
  });
});

describe("registration ↔ handler agreement (derived from the definitions)", () => {
  it.each([
    [REMIND_COMMAND_NAME, [WHEN_OPTION, WHAT_OPTION, CREATOR_OPTION]],
    [NOTE_COMMAND_NAME, [TEXT_OPTION, CREATOR_OPTION]],
    [GOAL_COMMAND_NAME, [GOAL_OPTION, DEADLINE_OPTION, CREATOR_OPTION]],
  ])("/%s registers every option its handler reads, in order", (name, options) => {
    const def = DISCORD_COMMAND_DEFINITIONS.find((d) => d.name === name);
    expect(def?.options.map((o) => o.name)).toEqual(options);
  });

  it("/goal declares a required 200-character title and an optional 40-character deadline", () => {
    const def = DISCORD_COMMAND_DEFINITIONS.find((d) => d.name === GOAL_COMMAND_NAME)!;
    expect(def.description).toBe("Set a goal with a deadline for a creator (staff only)");
    expect(def.options[0]).toMatchObject({
      name: GOAL_OPTION,
      type: COMMAND_OPTION_TYPE_STRING,
      required: true,
      min_length: 1,
      max_length: 200,
      description: "What they should achieve. The student sees it",
    });
    expect(def.options[1]).toMatchObject({
      name: DEADLINE_OPTION,
      type: COMMAND_OPTION_TYPE_STRING,
      required: false,
      max_length: 40,
      description: "today, tomorrow, friday, 3d, 2w, or 2026-11-20. Default: end of this week",
    });
    expect(def).not.toHaveProperty("dm_permission");
  });

  it("every REGISTERED command is one the dispatcher answers", async () => {
    for (const def of DISCORD_COMMAND_DEFINITIONS) {
      const res = await handleDiscordCommand({
        type: 2,
        data: { name: def.name, options: [] },
        member: { user: { id: SNOWFLAKE } },
      });
      expect(
        res.data?.content as string,
        `/${def.name} is registered but the dispatcher does not handle it`,
      ).not.toMatch(/don't know that command/i);
    }
  });

  it("the guard can actually fail — an UNREGISTERED name is rejected", async () => {
    // A guard that cannot fail is worse than no guard, so prove the negative.
    const unknown = "definitely-not-registered";
    expect(DISCORD_COMMAND_DEFINITIONS.map((d) => d.name)).not.toContain(unknown);
    const res = await handleDiscordCommand({
      type: 2,
      data: { name: unknown, options: [] },
      member: { user: { id: SNOWFLAKE } },
    });
    expect(res.data?.content as string).toMatch(/don't know that command/i);
  });

  it("every option declared `autocomplete` is one the autocomplete handler serves", async () => {
    const autocompleted = DISCORD_COMMAND_DEFINITIONS.flatMap((d) =>
      d.options.filter((o) => o.autocomplete).map((o) => o.name),
    );
    expect(autocompleted.length).toBeGreaterThan(0);

    for (const name of new Set(autocompleted)) {
      resolveDiscordActor.mockResolvedValueOnce({
        userId: "u",
        userName: "M",
        orgs: [{ orgId: "o", orgName: "Acme", orgKind: "brand" }],
      });
      searchRosterCreators.mockResolvedValueOnce([]);
      const res = await handleDiscordAutocomplete({
        type: 4,
        data: { name: "remind", options: [{ name, value: "x", focused: true }] },
        member: { user: { id: SNOWFLAKE } },
      });
      // A served option answers with SOMETHING (a match, or a named "no match"
      // row). An unserved one returns the empty list.
      expect(
        (res.data?.choices as unknown[]).length,
        `option "${name}" is registered as autocomplete but nothing serves it`,
      ).toBeGreaterThan(0);
    }
  });

  it("the autocomplete guard can fail — an unserved option returns nothing", async () => {
    const res = await handleDiscordAutocomplete({
      type: 4,
      data: {
        name: "remind",
        options: [{ name: "not-autocompleted", value: "x", focused: true }],
      },
      member: { user: { id: SNOWFLAKE } },
    });
    expect(res.data?.choices).toEqual([]);
  });

  it("every ROSTER command takes the SAME creator option (one picker, not two forks)", () => {
    for (const def of DISCORD_COMMAND_DEFINITIONS) {
      if (!ROSTER_COMMAND_NAMES.includes(def.name)) continue;
      const creator = def.options.find((o) => o.name === CREATOR_OPTION);
      expect(creator, `/${def.name} has no ${CREATOR_OPTION} option`).toBeDefined();
      // INVERTED (owner, 2026-08-09: "depending on the discord channel im in it
      // should know which student to push the notes and reminders to"). It used
      // to assert `required: true`. `creator:` is now OPTIONAL because a mapped
      // channel supplies it — but the handler still refuses and writes NOTHING
      // when neither the option nor the channel resolves anyone
      // (lib/discord/commands/__tests__/handle.test.ts pins that), so "optional"
      // is a UX affordance and never a licence to guess.
      expect(creator?.required).toBe(false);
      expect(creator?.autocomplete).toBe(true);
    }
  });

  it("creator is LAST on every ROSTER command — Discord rejects an optional option before a required one", () => {
    // Not cosmetic: this ordering rule is enforced by Discord's own bulk PUT,
    // so getting it wrong registers NOTHING and the owner sees no commands at
    // all. It became load-bearing the moment `creator` turned optional.
    // /trending has no options at all, so the rule is vacuous for it.
    for (const def of DISCORD_COMMAND_DEFINITIONS) {
      if (!ROSTER_COMMAND_NAMES.includes(def.name)) continue;
      expect(
        def.options[def.options.length - 1]?.name,
        `/${def.name} must list ${CREATOR_OPTION} last`,
      ).toBe(CREATOR_OPTION);
    }
  });

  it("registers no scope/permission fields beyond dm_permission — the array must stay valid for BOTH global and guild registration", () => {
    // CORRECTION (U8, verified against discord/discord-api-docs via find-docs):
    // `dm_permission` IS a documented, optional field on
    // `PUT /applications/{app}/guilds/{guild}/commands` (guild-scoped
    // registration) — it does NOT 400 there. The "invalid on a guild-scoped
    // command" belief this test used to encode does not hold for
    // `dm_permission` specifically (it's the newer `contexts` field, used for
    // the BOT_DM interaction context, that guild commands don't support).
    // `/trending` sets `dm_permission: false` deliberately (a feed is a
    // channel thing; a DM has no config, plan §8.3) — everything else stays
    // banned.
    for (const def of DISCORD_COMMAND_DEFINITIONS) {
      const keys = Object.keys(def);
      expect(keys).not.toContain("contexts");
      expect(keys).not.toContain("integration_types");
      expect(keys).not.toContain("default_member_permissions");
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛔ THE TWO SURFACES STAY SEPARATE.
 *
 * Owner, 2026-08-14: *"remind and note are on community and brand side only and
 * those work, /paid is only for the ripple ugc discord server"*. The split is
 * load-bearing: registration is a bulk PUT per target, so merging the arrays
 * would publish a payout-settlement command to every brand and community.
 */
describe("the Ripple-only surface", () => {
  it("holds /paid, and the shared surface does NOT", async () => {
    const { RIPPLE_ONLY_COMMAND_DEFINITIONS, PAID_COMMAND_NAME } = await import(
      "../definitions"
    );
    expect(RIPPLE_ONLY_COMMAND_DEFINITIONS.map((d) => d.name)).toEqual([
      PAID_COMMAND_NAME,
    ]);
    expect(DISCORD_COMMAND_DEFINITIONS.map((d) => d.name)).not.toContain(
      PAID_COMMAND_NAME,
    );
  });

  it("the two arrays share NO command name at all", async () => {
    const { RIPPLE_ONLY_COMMAND_DEFINITIONS } = await import("../definitions");
    const shared = new Set(DISCORD_COMMAND_DEFINITIONS.map((d) => d.name));
    for (const d of RIPPLE_ONLY_COMMAND_DEFINITIONS) {
      expect(shared.has(d.name), `${d.name} is in BOTH arrays`).toBe(false);
    }
  });

  it("its commands obey the same Discord rules as the shared ones", async () => {
    const { RIPPLE_ONLY_COMMAND_DEFINITIONS } = await import("../definitions");
    for (const d of RIPPLE_ONLY_COMMAND_DEFINITIONS) {
      expect(d.name).toMatch(/^[a-z][a-z0-9_-]{0,31}$/);
      expect(d.description.length).toBeGreaterThan(0);
      expect(d.description.length).toBeLessThanOrEqual(100);
      // Required options must precede optional ones or Discord rejects the PUT.
      const firstOptional = d.options.findIndex((o) => !o.required);
      if (firstOptional !== -1) {
        expect(d.options.slice(firstOptional).every((o) => !o.required)).toBe(true);
      }
    }
  });

  it("takes NO editor/creator option — WHO is paid comes from the channel", async () => {
    const { RIPPLE_ONLY_COMMAND_DEFINITIONS } = await import("../definitions");
    const names = RIPPLE_ONLY_COMMAND_DEFINITIONS.flatMap((d) =>
      d.options.map((o) => o.name),
    );
    // An option naming the payee would be a way to settle SOMEONE ELSE'S
    // withdrawal from a channel you are allowed to stand in.
    expect(names).not.toContain("creator");
    expect(names).not.toContain("editor");
    expect(names).not.toContain("user");
  });
});
