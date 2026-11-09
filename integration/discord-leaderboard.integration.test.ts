import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { runDiscordLeaderboards } from "@/worker/discord-leaderboard";
import { makeTestPrisma } from "./db";

const db = makeTestPrisma();
const seed = randomUUID();
const accounts = [`leader-${seed}`, `outsider-${seed}`];
const orgId = `coaching-${seed}`;
const guildId = "12345678901234001";
const channelId = "12345678901234002";
const morning = new Date("2026-11-09T16:00:00Z");

afterAll(async () => {
  vi.unstubAllGlobals();
  await db.user.deleteMany({ where: { id: { in: [orgId, ...accounts] } } });
  await db.$disconnect();
  await prisma.$disconnect();
});

it("claims a daily send once, replays a lost response by nonce, and scopes both the data and destination", async () => {
  await db.user.create({ data: {
    id: orgId, email: `${orgId}@example.invalid`, role: "BRAND", orgType: "COMMUNITY", brandName: "Fixture Community",
  } });
  const avatar = await sharp({ create: { width: 80, height: 120, channels: 3, background: "#a342df" } }).png().toBuffer();
  for (const [i, id] of accounts.entries()) {
    await db.user.create({ data: {
      id, email: `${id}@example.invalid`, name: i === 0 ? "Fixture Creator" : "Outsider",
      image: i === 0 ? "https://lh3.googleusercontent.com/a/leader-photo" : "https://lh3.googleusercontent.com/a/outsider-photo",
    } });
    const account = await db.connectedAccount.create({
      data: {
        userId: id, username: id, platform: "INSTAGRAM", platformUserId: id,
        accessToken: "test-only",
      },
    });
    await db.platformPost.create({ data: {
      connectedAccountId: account.id, platform: "INSTAGRAM", platformPostId: id,
      permalinkUrl: "https://www.instagram.com/reel/TestPost/", viewCount: i === 0 ? 333 : 999999,
      postedAt: new Date("2026-11-01"),
    } });
    await db.platformPost.create({ data: {
      connectedAccountId: account.id, platform: "INSTAGRAM", platformPostId: `${id}-old`,
      permalinkUrl: "https://www.instagram.com/reel/OutOfWindow/", viewCount: 999999,
      postedAt: new Date("2026-09-01"),
    } });
  }
  await db.brandMembership.create({ data: { brandId: orgId, creatorId: accounts[0] } });
  const campaign = await db.campaign.create({ data: { userId: orgId, brandId: orgId, name: "Fixture master" } });
  const connection = await db.campaignMessaging.create({ data: {
    campaignId: campaign.id,
    platform: "DISCORD",
    guildId,
    botAccessToken: encrypt("test-token"),
    leaderboardGuildId: guildId,
    leaderboardChannelId: channelId,
    leaderboardChannelName: "rankings",
    leaderboardConfiguredAt: new Date("2026-11-08T17:00:00Z"),
    mentionRoleIds: [],
    mentionUserIds: [],
  } });
  let hideWhilePreparing = false;
  let removeWhileLoadingPhoto = false;
  let posts = 0;
  const nonces = new Set<string>();
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === "lh3.googleusercontent.com") {
      expect(url.pathname).toBe("/a/leader-photo");
      expect(init.redirect).toBe("error");
      if (removeWhileLoadingPhoto) {
        await db.brandMembership.deleteMany({ where: { brandId: orgId, creatorId: accounts[0] } });
      }
      return new Response(Uint8Array.from(avatar), { headers: { "Content-Type": "image/png" } });
    }
    const path = url.pathname;
    if (init.method === "GET") {
      expect(path).toMatch(new RegExp(`/channels/${channelId}$`));
      if (hideWhilePreparing) {
        await db.user.update({ where: { id: orgId }, data: { hiddenMemberBlocks: ["leaderboard"] } });
      }
      return Response.json({ id: channelId, guild_id: guildId, type: 0 });
    }
    expect(init.method).toBe("POST");
    expect(path).toMatch(new RegExp(`/channels/${channelId}/messages$`));
    expect(new Headers(init.headers).has("content-type")).toBe(false);
    const body = init.body as FormData;
    const file = body.get("files[0]") as File;
    expect(file.name).toBe("creator-leaderboard.png");
    expect(file.type).toBe("image/png");
    const png = Buffer.from(await file.arrayBuffer());
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    const pixel = await sharp(png).extract({ left: 232, top: 392, width: 1, height: 1 }).raw().toBuffer();
    expect([...pixel.subarray(0, 3)]).toEqual([163, 66, 223]);
    const raw = String(body.get("payload_json"));
    const payload = JSON.parse(raw);
    expect(raw).toContain("Fixture Creator");
    expect(raw).toContain("333 views");
    expect(raw).toContain("[Instagram post](https://www.instagram.com/reel/TestPost/)");
    expect(raw).not.toContain("Outsider");
    expect(raw).not.toContain("googleusercontent.com");
    expect(raw).not.toContain("OutOfWindow");
    expect(payload.embeds[0].image.url).toBe("attachment://creator-leaderboard.png");
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(payload.enforce_nonce).toBe(true);
    posts++;
    nonces.add(payload.nonce);
    if (posts === 1) throw new Error("Connection lost after Discord stored the message");
    return Response.json({ id: "12345678901234003" });
  });

  await Promise.all([runDiscordLeaderboards(() => morning), runDiscordLeaderboards(() => morning)]);
  expect(posts).toBe(1);
  const pending = await db.campaignMessaging.findUniqueOrThrow({ where: { id: connection.id } });
  expect(pending.leaderboardDeliveryState).toBe("SENDING");
  expect(pending.leaderboardLastSentAt).toBeNull();

  const retry = new Date("2026-11-09T16:01:00Z");
  await expect(runDiscordLeaderboards(() => retry)).resolves.toMatchObject({ sent: 1 });
  expect(posts).toBe(2);
  expect(nonces.size).toBe(1);
  const sent = await db.campaignMessaging.findUniqueOrThrow({ where: { id: connection.id } });
  expect(sent.leaderboardDeliveryState).toBe("SENT");
  expect(sent.leaderboardLastSentAt).toEqual(retry);
  await runDiscordLeaderboards(() => new Date("2026-11-09T16:02:00Z"));
  expect(posts).toBe(2);

  removeWhileLoadingPhoto = true;
  await runDiscordLeaderboards(() => new Date("2026-11-10T16:00:00Z"));
  expect(posts).toBe(2);
  expect((await db.campaignMessaging.findUniqueOrThrow({ where: { id: connection.id } })).leaderboardDeliverySlot).toBe("2026-11-09");

  removeWhileLoadingPhoto = false;
  await db.brandMembership.create({ data: { brandId: orgId, creatorId: accounts[0] } });
  hideWhilePreparing = true;
  await runDiscordLeaderboards(() => new Date("2026-11-10T16:00:00Z"));
  expect(posts).toBe(2);
  const afterPrivacyChange = await db.campaignMessaging.findUniqueOrThrow({ where: { id: connection.id } });
  expect(afterPrivacyChange.leaderboardDeliverySlot).toBe("2026-11-09");
});
