/**
 * Slack provider tests (mocked global fetch).
 *
 * Covers: sendApprovalMessage posts Block Kit with approve_post/reject_post
 * action_ids + the signed URL and returns the ts; updateApprovalMessage calls
 * chat.update and strips the actions block; fetchChannels paginates via cursor;
 * a `{ ok: false }` envelope throws (Slack returns 200 on logical failure); an
 * empty bot token throws SlackConfigError; exchangeSlackOAuthCode returns the
 * bot token + team.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  sendApprovalMessage,
  updateApprovalMessage,
  fetchChannels,
  exchangeSlackOAuthCode,
  SlackConfigError,
  type SlackSendConfig,
  type ApprovalPostInfo,
} from "../slack";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const config: SlackSendConfig = {
  slackBotToken: "xoxb-token",
  slackChannelId: "C123",
  mentionUserIds: ["U999"],
};

const post: ApprovalPostInfo = {
  id: "post-xyz",
  description: "New reel ready",
  scheduledAt: new Date("2026-07-01T12:00:00Z"),
  videoUrl: "https://s3.example.com/signed?sig=abc",
  campaignName: "Launch",
  submittedBy: "Creator Sam",
};

describe("slack provider (mocked fetch)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("sendApprovalMessage posts Block Kit buttons + signed URL, returns ts", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, ts: "1700.0001" }));

    const ts = await sendApprovalMessage(config, post);
    expect(ts).toBe("1700.0001");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://slack.com/api/chat.postMessage");
    expect(init.headers.Authorization).toBe("Bearer xoxb-token");

    const payload = JSON.parse(init.body as string);
    expect(payload.channel).toBe("C123");
    const actions = payload.blocks.find((b: { type: string }) => b.type === "actions");
    const actionIds = actions.elements.map((e: { action_id: string }) => e.action_id);
    expect(actionIds).toEqual(["approve_post:post-xyz", "reject_post:post-xyz"]);
    // values carry the bare post id too.
    expect(actions.elements[0].value).toBe("post-xyz");
    expect(JSON.stringify(payload.blocks)).toContain("https://s3.example.com/signed?sig=abc");
    // Mention prefix present.
    expect(JSON.stringify(payload.blocks)).toContain("<@U999>");
  });

  it("updateApprovalMessage calls chat.update with channel+ts and no actions block", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));

    await updateApprovalMessage("xoxb-token", "C123", "1700.0001", "REJECTED", "Brand Bee");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://slack.com/api/chat.update");
    const payload = JSON.parse(init.body as string);
    expect(payload.channel).toBe("C123");
    expect(payload.ts).toBe("1700.0001");
    expect(payload.blocks.some((b: { type: string }) => b.type === "actions")).toBe(false);
    expect(JSON.stringify(payload.blocks)).toContain("Brand Bee");
  });

  it("updateApprovalMessage quotes a multi-line reject reason in the edited message", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));

    await updateApprovalMessage(
      "xoxb-token",
      "C123",
      "1700.0001",
      "REJECTED",
      "Brand Bee",
      "Too dark\nre-shoot please",
    );

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const text = payload.blocks[0].text.text as string;
    expect(text).toContain("> Too dark");
    expect(text).toContain("> re-shoot please");
  });

  it("updateApprovalMessage ignores a reason on APPROVED", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await updateApprovalMessage(
      "xoxb-token",
      "C123",
      "1700.0001",
      "APPROVED",
      "Brand Bee",
      "should not render",
    );
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(JSON.stringify(payload.blocks)).not.toContain("should not render");
  });

  it("fetchChannels follows cursor pagination and skips archived", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          channels: [
            { id: "C1", name: "general" },
            { id: "C2", name: "old", is_archived: true },
          ],
          response_metadata: { next_cursor: "PAGE2" },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          channels: [{ id: "C3", name: "random" }],
          response_metadata: { next_cursor: "" },
        }),
      );

    const channels = await fetchChannels("xoxb-token");
    expect(channels).toEqual([
      { id: "C1", name: "general" },
      { id: "C3", name: "random" },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Second call carries the cursor.
    expect(fetchMock.mock.calls[1][0]).toContain("cursor=PAGE2");
  });

  it("throws on a Slack ok:false envelope (200 with logical error)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: false, error: "channel_not_found" }));
    await expect(sendApprovalMessage(config, post)).rejects.toThrow(/channel_not_found/);
  });

  it("throws a clear SlackConfigError on an empty bot token (no crash)", async () => {
    const bad: SlackSendConfig = { ...config, slackBotToken: "" };
    await expect(sendApprovalMessage(bad, post)).rejects.toBeInstanceOf(SlackConfigError);
    await expect(
      updateApprovalMessage("", "C1", "1.0", "APPROVED", "X"),
    ).rejects.toBeInstanceOf(SlackConfigError);
    await expect(fetchChannels("")).rejects.toBeInstanceOf(SlackConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exchangeSlackOAuthCode returns the bot token + team identity", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        access_token: "xoxb-new-bot",
        scope: "chat:write,channels:read",
        bot_user_id: "B123",
        team: { id: "T42", name: "Acme" },
      }),
    );

    const res = await exchangeSlackOAuthCode({
      code: "code-1",
      clientId: "cid",
      clientSecret: "secret",
      redirectUri: "https://app/api/oauth/slack/callback",
    });
    expect(res.botToken).toBe("xoxb-new-bot");
    expect(res.teamId).toBe("T42");
    expect(res.teamName).toBe("Acme");
    expect(res.botUserId).toBe("B123");
  });

  it("exchangeSlackOAuthCode throws SlackConfigError when client creds missing", async () => {
    await expect(
      exchangeSlackOAuthCode({
        code: "c",
        clientId: "",
        clientSecret: "",
        redirectUri: "https://x",
      }),
    ).rejects.toBeInstanceOf(SlackConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
