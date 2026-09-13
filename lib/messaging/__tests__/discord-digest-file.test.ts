/**
 * sendDigestMessage — multipart file attachment + JSON fallback (mocked fetch).
 *
 * This is a TRANSPORT test. The only caller that still passes a file is the
 * post-referencing ALERT path (lib/alerts/discord-ping.ts); the daily creator
 * rundown is text-only and attaches nothing (see
 * lib/community/__tests__/digest-delivery-fallback.test.ts), so the fixture
 * below is an alert embed, not a rundown.
 *
 * Covers the alert media path added for post-referencing alerts:
 *   - with a file → a well-formed multipart body (payload_json + files[0]),
 *     Authorization header present, Content-Type NOT hand-set (fetch derives
 *     the boundary), and the embed rides in payload_json;
 *   - without a file → the unchanged JSON embed path still works;
 *   - a thumbnail-only embed (embed.image.url) uses the JSON path, no file;
 *   - an empty bot token throws DiscordConfigError on both paths (never crashes).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  sendDigestMessage,
  DiscordConfigError,
  type DiscordEmbed,
  type DiscordFileAttachment,
} from "../discord";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const config = { botAccessToken: "bot-token-123", channelId: "chan-99" };

const embed: DiscordEmbed = {
  title: "Post ready for review",
  description: "A new video is waiting on your approval.",
  color: 0x57f287,
};

describe("sendDigestMessage — media attachment", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("uploads a multipart body (payload_json + files[0]) when a file is passed", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "msg-1" }));
    const file: DiscordFileAttachment = {
      filename: "post-preview.mp4",
      bytes: new Uint8Array([1, 2, 3, 4]),
      contentType: "video/mp4",
    };

    const id = await sendDigestMessage(config, embed, file);
    expect(id).toBe("msg-1");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${process.env.DISCORD_API_BASE?.trim() || "https://discord.com/api/v10"}/channels/chan-99/messages`);
    expect(init.method).toBe("POST");
    // Auth present; Content-Type is NOT hand-set (fetch sets the boundary).
    expect(init.headers.Authorization).toBe("Bot bot-token-123");
    expect(init.headers["Content-Type"]).toBeUndefined();

    // Body is a well-formed multipart FormData.
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    const payload = form.get("payload_json");
    expect(typeof payload).toBe("string");
    const parsed = JSON.parse(payload as string);
    expect(parsed.embeds[0].title).toBe("Post ready for review");
    const filePart = form.get("files[0]");
    expect(filePart).toBeInstanceOf(Blob);
    expect((filePart as File).name ?? "post-preview.mp4").toContain("post-preview.mp4");
    expect(await (filePart as Blob).arrayBuffer()).toEqual(
      new Uint8Array([1, 2, 3, 4]).buffer,
    );
  });

  it("uses the JSON embed path (no file) when no attachment is given", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "msg-2" }));

    const id = await sendDigestMessage(config, embed);
    expect(id).toBe("msg-2");

    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(typeof init.body).toBe("string");
    const parsed = JSON.parse(init.body as string);
    expect(parsed.embeds[0].title).toBe("Post ready for review");
  });

  it("renders a thumbnail via embed.image.url on the JSON path (no file)", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "msg-3" }));

    const withImage: DiscordEmbed = {
      ...embed,
      image: { url: "https://cdn.example.com/thumb.jpg" },
    };
    await sendDigestMessage(config, withImage);

    const [, init] = fetchMock.mock.calls[0];
    expect(typeof init.body).toBe("string");
    const parsed = JSON.parse(init.body as string);
    expect(parsed.embeds[0].image.url).toBe("https://cdn.example.com/thumb.jpg");
  });

  it("throws DiscordConfigError on an empty bot token (both paths), never fetches", async () => {
    await expect(
      sendDigestMessage({ botAccessToken: "", channelId: "chan-99" }, embed),
    ).rejects.toBeInstanceOf(DiscordConfigError);
    await expect(
      sendDigestMessage({ botAccessToken: "  ", channelId: "chan-99" }, embed, {
        filename: "v.mp4",
        bytes: new Uint8Array([1]),
      }),
    ).rejects.toBeInstanceOf(DiscordConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
