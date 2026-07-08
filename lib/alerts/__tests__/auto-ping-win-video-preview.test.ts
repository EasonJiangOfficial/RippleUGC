/**
 * The view-milestone WIN embed now carries a clickable video link + thumbnail
 * preview: `url` makes the "X hit N views" title open the actual post, and
 * `imageUrl` renders the video's thumbnail as the embed image. Both are
 * optional — when absent, the embed is exactly the old text-only card.
 *
 * Mocks the Discord transport + connection lookup + routing so we can assert
 * the embed handed to `sendDigestMessage` without touching the network.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findFirst = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { campaignMessaging: { findFirst } },
}));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => `decrypted:${s}` }));

const sendDigestMessage = vi.hoisted(() => vi.fn().mockResolvedValue("msg-1"));
vi.mock("@/lib/messaging/discord", () => ({ sendDigestMessage }));

const resolveAlertTarget = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/alert-routing", () => ({ resolveAlertTarget }));

import { autoPingWin } from "@/lib/alerts/auto-ping";

beforeEach(() => {
  vi.clearAllMocks();
  findFirst.mockResolvedValue({
    id: "c1",
    guildId: "g1",
    channelId: "ch1",
    botAccessToken: "enc-token",
    winsChannelId: "wins-1",
    alertRouting: {},
  });
  resolveAlertTarget.mockReturnValue({ autoPing: true, target: "wins" });
});

describe("autoPingWin — video preview on view-milestone wins", () => {
  it("attaches the clickable post link + thumbnail image to the embed", async () => {
    const ok = await autoPingWin({
      orgId: "org-1",
      alertType: "view-milestone",
      title: "Alice hit 10,000 views 🎉",
      body: "A post just crossed 10,000 views on INSTAGRAM. Nice milestone!",
      url: "https://www.instagram.com/reel/abc123/",
      imageUrl: "https://cdn.example/thumb.jpg",
    });

    expect(ok).toBe(true);
    expect(sendDigestMessage).toHaveBeenCalledTimes(1);
    const embed = sendDigestMessage.mock.calls[0][1];
    // Clickable title → the video.
    expect(embed.url).toBe("https://www.instagram.com/reel/abc123/");
    // Thumbnail preview image.
    expect(embed.image).toEqual({ url: "https://cdn.example/thumb.jpg" });
    expect(embed.title).toContain("hit 10,000 views");
    expect(embed.footer).toEqual({ text: "RippleUGC win" });
  });

  it("omits url/image when not provided (unchanged text-only card)", async () => {
    await autoPingWin({
      orgId: "org-1",
      alertType: "view-milestone",
      title: "Alice hit 5,000 views 🎉",
      body: "A post just crossed 5,000 views on INSTAGRAM. Nice milestone!",
    });

    const embed = sendDigestMessage.mock.calls[0][1];
    expect(embed.url).toBeUndefined();
    expect(embed.image).toBeUndefined();
    expect(embed.title).toContain("hit 5,000 views");
  });
});
