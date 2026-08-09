/**
 * lib/discord/commands/interaction — pure parsers over an UNTRUSTED Discord
 * interaction envelope.
 *
 * Every assertion here is about hostile or malformed input: the signature check
 * upstream proves the body came FROM Discord, never that its shape is what we
 * expect, and a cast that trusts `data.options` is exactly how a 500 reaches a
 * live webhook.
 */
import { describe, it, expect } from "vitest";
import {
  commandActorId,
  commandName,
  stringOption,
  focusedOption,
  ephemeralReply,
  autocompleteReply,
  AUTOCOMPLETE_MAX_CHOICES,
  AUTOCOMPLETE_CHOICE_NAME_MAX,
  AUTOCOMPLETE_CHOICE_VALUE_MAX,
  type CommandInteraction,
} from "../interaction";
import {
  DISCORD_RESPONSE_MESSAGE,
  DISCORD_RESPONSE_AUTOCOMPLETE_RESULT,
  DISCORD_FLAG_EPHEMERAL,
} from "@/lib/messaging/discord";

const SNOWFLAKE = "123456789012345678";

describe("commandActorId", () => {
  it("reads member.user.id in a guild", () => {
    expect(commandActorId({ member: { user: { id: SNOWFLAKE } } })).toBe(SNOWFLAKE);
  });

  it("reads user.id in a DM", () => {
    expect(commandActorId({ user: { id: SNOWFLAKE } })).toBe(SNOWFLAKE);
  });

  it("prefers member.user over user when both are present", () => {
    expect(
      commandActorId({
        member: { user: { id: SNOWFLAKE } },
        user: { id: "999999999999999999" },
      }),
    ).toBe(SNOWFLAKE);
  });

  it("returns null — never a placeholder — when there is no plausible id", () => {
    // This id IS the identity; "discord-unknown" must never become a user.
    expect(commandActorId({})).toBeNull();
    expect(commandActorId({ member: {} })).toBeNull();
    expect(commandActorId({ user: { id: "" } })).toBeNull();
    expect(commandActorId({ user: { id: "not-a-snowflake" } })).toBeNull();
    expect(commandActorId({ user: { id: "12345" } })).toBeNull();
    expect(
      commandActorId({ user: { id: 123456789012345678 as unknown as string } }),
    ).toBeNull();
  });
});

describe("stringOption", () => {
  const base: CommandInteraction = {
    type: 2,
    data: {
      name: "note",
      options: [
        { name: "creator", type: 3, value: "  org1:cre1  " },
        { name: "text", type: 3, value: "hello" },
        { name: "blank", type: 3, value: "   " },
        { name: "numeric", type: 4, value: 42 },
      ],
    },
  };

  it("returns the trimmed value", () => {
    expect(stringOption(base, "creator")).toBe("org1:cre1");
    expect(stringOption(base, "text")).toBe("hello");
  });

  it("returns null for absent, blank, and non-string options", () => {
    expect(stringOption(base, "missing")).toBeNull();
    expect(stringOption(base, "blank")).toBeNull();
    // Every registered option is a STRING; a number means the payload did not
    // come from our registration, so it is treated as absent rather than cast.
    expect(stringOption(base, "numeric")).toBeNull();
  });

  it("survives a malformed options tree instead of throwing", () => {
    for (const options of [
      undefined,
      null,
      "not-an-array",
      42,
      {},
      [null, 7, "x", { novalue: 1 }, { name: 5, value: "y" }],
    ]) {
      expect(() =>
        stringOption({ data: { options } } as CommandInteraction, "creator"),
      ).not.toThrow();
      expect(
        stringOption({ data: { options } } as CommandInteraction, "creator"),
      ).toBeNull();
    }
  });

  it("does NOT descend into a sub-command tree (none is ever registered)", () => {
    const nested: CommandInteraction = {
      data: {
        name: "ripple",
        options: [
          { name: "remind", type: 1, options: [{ name: "creator", value: "x" }] },
        ],
      },
    };
    expect(stringOption(nested, "creator")).toBeNull();
  });
});

describe("commandName", () => {
  it("returns the name or null", () => {
    expect(commandName({ data: { name: "remind" } })).toBe("remind");
    expect(commandName({ data: {} })).toBeNull();
    expect(commandName({})).toBeNull();
    expect(commandName({ data: { name: 7 as unknown as string } })).toBeNull();
  });
});

describe("focusedOption", () => {
  it("returns the option being typed in, with its partial text", () => {
    expect(
      focusedOption({
        data: {
          options: [
            { name: "creator", value: "sa", focused: true },
            { name: "text", value: "hi" },
          ],
        },
      }),
    ).toEqual({ name: "creator", query: "sa" });
  });

  it("reports an EMPTY query when the box was focused but nothing typed", () => {
    // Autocomplete fires on focus. An empty query must list the roster, so it
    // has to be distinguishable from "no focused option at all".
    expect(
      focusedOption({ data: { options: [{ name: "creator", value: "", focused: true }] } }),
    ).toEqual({ name: "creator", query: "" });
    expect(
      focusedOption({ data: { options: [{ name: "creator", focused: true }] } }),
    ).toEqual({ name: "creator", query: "" });
  });

  it("returns null when nothing is focused", () => {
    expect(focusedOption({ data: { options: [{ name: "creator", value: "x" }] } })).toBeNull();
    expect(focusedOption({})).toBeNull();
  });

  it("treats a truthy-but-not-true `focused` as NOT focused", () => {
    expect(
      focusedOption({
        data: { options: [{ name: "creator", value: "x", focused: "yes" }] },
      }),
    ).toBeNull();
  });
});

describe("ephemeralReply", () => {
  it("is a CHANNEL_MESSAGE_WITH_SOURCE carrying the EPHEMERAL flag", () => {
    const r = ephemeralReply("hi");
    expect(r.type).toBe(DISCORD_RESPONSE_MESSAGE);
    expect(r.data?.flags).toBe(DISCORD_FLAG_EPHEMERAL);
    expect(r.data?.content).toBe("hi");
  });

  it("suppresses mentions so an echoed name cannot ping a server", () => {
    const r = ephemeralReply("@everyone look");
    expect(r.data?.allowed_mentions).toEqual({ parse: [] });
  });

  it("clamps to Discord's 2000-char message limit", () => {
    const r = ephemeralReply("x".repeat(5000));
    expect((r.data?.content as string).length).toBe(2000);
  });
});

describe("autocompleteReply", () => {
  it("is an APPLICATION_COMMAND_AUTOCOMPLETE_RESULT", () => {
    const r = autocompleteReply([{ name: "Sam", value: "o:c" }]);
    expect(r.type).toBe(DISCORD_RESPONSE_AUTOCOMPLETE_RESULT);
    expect(r.data?.choices).toEqual([{ name: "Sam", value: "o:c" }]);
  });

  it("clamps to 25 choices — exceeding it 400s the WHOLE response", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      name: `n${i}`,
      value: `v${i}`,
    }));
    const choices = autocompleteReply(many).data?.choices as unknown[];
    expect(choices).toHaveLength(AUTOCOMPLETE_MAX_CHOICES);
  });

  it("clamps each choice's name and value to 100 chars", () => {
    const r = autocompleteReply([
      { name: "n".repeat(300), value: "v".repeat(300) },
    ]);
    const [choice] = r.data?.choices as Array<{ name: string; value: string }>;
    expect(choice.name.length).toBe(AUTOCOMPLETE_CHOICE_NAME_MAX);
    expect(choice.value.length).toBe(AUTOCOMPLETE_CHOICE_VALUE_MAX);
  });

  it("accepts an empty list", () => {
    expect(autocompleteReply([]).data?.choices).toEqual([]);
  });
});
