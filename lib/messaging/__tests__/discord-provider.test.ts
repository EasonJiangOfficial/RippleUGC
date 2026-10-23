/**
 * Discord provider tests (mocked global fetch).
 *
 * Covers: sendApprovalMessage posts an embed + Approve/Reject buttons with the
 * right custom_ids and the SIGNED video URL, and returns the message id;
 * updateApprovalMessage PATCHes the message and strips the buttons; fetchChannels
 * filters to text channels; and an empty bot token throws a clear DiscordConfigError
 * (never crashes) for every send/update path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  sendApprovalMessage,
  updateApprovalMessage,
  fetchChannels,
  DiscordConfigError,
  type DiscordSendConfig,
  type ApprovalPostInfo,
} from "../discord";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const config: DiscordSendConfig = {
  botAccessToken: "bot-token-123",
  channelId: "chan-99",
  guildId: "guild-1",
  mentionUserIds: ["111"],
  mentionRoleIds: ["222"],
};

const post: ApprovalPostInfo = {
  id: "post-abc",
  description: "Check out my new video",
  scheduledAt: new Date("2026-07-01T12:00:00Z"),
  videoUrl: "https://s3.example.com/signed-video?sig=xyz",
  campaignName: "Summer Push",
  submittedBy: "Creator Jane",
};

describe("discord provider (mocked fetch)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("sendApprovalMessage posts buttons + signed URL and returns the message id", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "msg-777" }));

    const id = await sendApprovalMessage(config, post);
    expect(id).toBe("msg-777");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${process.env.DISCORD_API_BASE?.trim() || "https://discord.com/api/v10"}/channels/chan-99/messages`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bot bot-token-123");

    const payload = JSON.parse(init.body as string);
    // Buttons carry the exact custom_ids the webhook parses.
    const row = payload.components[0];
    const ids = row.components.map((c: { custom_id: string }) => c.custom_id);
    expect(ids).toEqual(["approve:post-abc", "reject:post-abc"]);
    // Signed video URL is embedded, not a public URL.
    expect(JSON.stringify(payload.embeds)).toContain(
      "https://s3.example.com/signed-video?sig=xyz",
    );
    // Mentions are restricted via allowed_mentions.
    expect(payload.allowed_mentions.users).toEqual(["111"]);
    expect(payload.allowed_mentions.roles).toEqual(["222"]);
  });

  it("updateApprovalMessage PATCHes the message and clears the buttons", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "msg-777" }));

    await updateApprovalMessage("bot-token-123", "chan-99", "msg-777", "APPROVED", "Brand Bob");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${process.env.DISCORD_API_BASE?.trim() || "https://discord.com/api/v10"}/channels/chan-99/messages/msg-777`);
    expect(init.method).toBe("PATCH");
    const payload = JSON.parse(init.body as string);
    expect(payload.components).toEqual([]); // buttons stripped
    expect(JSON.stringify(payload.embeds)).toContain("Brand Bob");
  });

  it("updateApprovalMessage block-quotes a multi-line reject reason in the embed", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "msg-777" }));

    await updateApprovalMessage(
      "bot-token-123",
      "chan-99",
      "msg-777",
      "REJECTED",
      "Brand Bob",
      "Too dark\nre-shoot please",
    );

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(payload.embeds[0].description).toContain("> Too dark");
    expect(payload.embeds[0].description).toContain("> re-shoot please");
  });

  it("updateApprovalMessage ignores a reason on APPROVED", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "msg-777" }));
    await updateApprovalMessage(
      "bot-token-123",
      "chan-99",
      "msg-777",
      "APPROVED",
      "Brand Bob",
      "should not render",
    );
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(JSON.stringify(payload.embeds)).not.toContain("should not render");
  });

  it("fetchChannels lists only postable text channels", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse([
        { id: "c1", name: "general", type: 0 }, // text → keep
        { id: "c2", name: "voice", type: 2 }, // voice → drop
        { id: "c3", name: "news", type: 5 }, // announcement → keep
        { id: "c4", name: "category", type: 4 }, // category → drop
      ]),
    );

    const channels = await fetchChannels("bot-token-123", "guild-1");
    expect(channels).toEqual([
      { id: "c1", name: "general" },
      { id: "c3", name: "news" },
    ]);
  });

  it("throws a clear DiscordConfigError on an empty bot token (no crash)", async () => {
    const bad: DiscordSendConfig = { ...config, botAccessToken: "" };
    await expect(sendApprovalMessage(bad, post)).rejects.toBeInstanceOf(DiscordConfigError);
    await expect(
      updateApprovalMessage("", "chan-99", "msg-1", "REJECTED", "X"),
    ).rejects.toBeInstanceOf(DiscordConfigError);
    await expect(fetchChannels("", "guild-1")).rejects.toBeInstanceOf(DiscordConfigError);
    // fetch must never have been called when creds are missing.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces an upstream API error message (never silent)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Missing Access", code: 50001 }, 403));
    await expect(sendApprovalMessage(config, post)).rejects.toThrow(/403/);
  });
});
