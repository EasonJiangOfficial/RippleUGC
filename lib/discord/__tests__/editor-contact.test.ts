import { beforeEach, describe, expect, it, vi } from "vitest";
const fetchMember = vi.hoisted(() => vi.fn());
vi.mock("../rest", () => ({ fetchGuildMember: fetchMember }));
vi.mock("../community-config", () => ({
  getDiscordMembershipConfig: () => ({
    configured: true,
    value: { guildId: "guild", botToken: "test" },
  }),
}));
import { editorDiscordContact } from "../editor-contact";
beforeEach(() => {
  vi.clearAllMocks();
});
describe("editor Discord display", () => {
  it("uses the actual username, never a display-name guess, and deduplicates reads", async () => {
    fetchMember.mockResolvedValue({
      ok: true,
      value: {
        user: { username: "real.editor", global_name: "Different name" },
      },
    });
    const [a, b] = await Promise.all([
      editorDiscordContact("100000000000000011"),
      editorDiscordContact("100000000000000011"),
    ]);
    expect(a).toEqual({
      discordUsername: "real.editor",
      discordMention: "<@100000000000000011>",
    });
    expect(b).toEqual(a);
    expect(fetchMember).toHaveBeenCalledTimes(1);
  });
  it("returns no fabricated handle when the editor has not linked Discord", async () => {
    expect(await editorDiscordContact(null)).toEqual({
      discordUsername: null,
      discordMention: null,
    });
    expect(fetchMember).not.toHaveBeenCalled();
  });
  it("returns no guessed username on Discord failure", async () => {
    fetchMember.mockResolvedValue({
      ok: false,
      failure: { kind: "not_found" },
    });
    expect(
      (await editorDiscordContact("100000000000000012")).discordUsername,
    ).toBeNull();
  });
});
