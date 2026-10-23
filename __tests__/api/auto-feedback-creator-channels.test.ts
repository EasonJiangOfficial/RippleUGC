/**
 * Route tests: /api/brand/messaging/[platform]/channels — the brand-only,
 * IDOR-safe per-creator channel mapping (R1, R4).
 *
 * Covers test-matrix E27 / INT-13: brand-auth only (a creator gets 403 via
 * requireBrandSession), a brand can only map creators in ITS OWN roster, and a
 * PUT/DELETE only touches a connection owned by the caller's brand.
 *
 * Plus the third caller-supplied value — the CHANNEL. Owning the connection
 * does not make an arbitrary snowflake yours: the Discord bot token is
 * app-wide, so an unvalidated channel id routes a creator's approval card
 * (signed raw-video link + live Approve/Reject buttons) into another tenant's
 * server. PUT must scope the id to this connection's own guild/workspace.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const session = vi.hoisted(() => ({
  brandId: "brand-1" as string | null,
  error: null as null | { status: number },
}));

const channelsLib = vi.hoisted(() => ({
  upsert: vi.fn(async (..._a: any[]) => {}),
  remove: vi.fn(async (..._a: any[]) => {}),
  isCreator: true,
}));

const store = vi.hoisted(() => ({ messaging: [] as any[] }));

// The channels the connected bot can actually see, per platform. `throws`
// simulates an unreachable Discord/Slack API (fail-closed check).
const workspace = vi.hoisted(() => ({
  discord: [{ id: "own-chan", name: "approvals" }] as { id: string; name: string }[],
  slack: [{ id: "C-own", name: "approvals" }] as { id: string; name: string }[],
  throws: false,
  discordCalls: [] as Array<[string, string]>,
}));

vi.mock("@/lib/encrypt", () => ({
  decrypt: (s: string) => s.replace(/^enc:/, ""),
}));

vi.mock("@/lib/messaging/discord", () => ({
  fetchChannels: vi.fn(async (token: string, guildId: string) => {
    workspace.discordCalls.push([token, guildId]);
    if (workspace.throws) throw new Error("discord unreachable");
    return workspace.discord;
  }),
}));

vi.mock("@/lib/messaging/slack", () => ({
  fetchChannels: vi.fn(async (_token: string) => {
    if (workspace.throws) throw new Error("slack unreachable");
    return workspace.slack;
  }),
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: vi.fn(async () => {
    if (session.error) {
      return { userId: null, brandId: null, teamRole: null, error: session.error };
    }
    return { userId: session.brandId, brandId: session.brandId, teamRole: "OWNER", error: null };
  }),
}));

vi.mock("@/lib/prisma", () => {
  const matchWhere = (row: any, where: any): boolean =>
    Object.entries(where ?? {}).every(([k, v]) => {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        return matchWhere(row[k] ?? {}, v);
      }
      return row[k] === v;
    });
  return {
    prisma: {
      campaignMessaging: {
        findFirst: vi.fn(async ({ where }: any) => {
          // where: { platform, campaign: { brandId, userId } } OR { id, campaign }
          return (
            store.messaging.find((m) => matchWhere(m, where)) ?? null
          );
        }),
      },
    },
  };
});

vi.mock("@/lib/approval/channels", () => ({
  listBrandCreators: vi.fn(async () => [
    { id: "creatorA", name: "A", email: "a@x.com" },
  ]),
  getOwnedMessagingId: vi.fn(async (id: string) => id),
  isBrandCreator: vi.fn(async () => channelsLib.isCreator),
  upsertCreatorChannel: (...a: unknown[]) => channelsLib.upsert(...a),
  removeCreatorChannel: (...a: unknown[]) => channelsLib.remove(...a),
  listCreatorChannels: vi.fn(async () => []),
}));

import {
  GET,
  PUT,
  DELETE,
} from "@/app/api/brand/messaging/[platform]/channels/route";

const ctx = (platform: string) => ({ params: Promise.resolve({ platform }) });
const body = (b: unknown) =>
  new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(b) });

beforeEach(() => {
  session.brandId = "brand-1";
  session.error = null;
  channelsLib.isCreator = true;
  channelsLib.upsert.mockClear();
  channelsLib.remove.mockClear();
  store.messaging.length = 0;
  workspace.discord = [{ id: "own-chan", name: "approvals" }];
  workspace.slack = [{ id: "C-own", name: "approvals" }];
  workspace.throws = false;
  workspace.discordCalls.length = 0;
  // A Discord connection owned by brand-1's master campaign.
  store.messaging.push({
    id: "msg-1",
    platform: "DISCORD",
    campaign: { brandId: "brand-1", userId: "brand-1" },
    guildId: "guild-own",
    botAccessToken: "enc:bot-token",
    slackBotToken: null,
  });
});

describe("channels route — R4 brand-auth only", () => {
  it("a creator (requireBrandSession 403) is rejected", async () => {
    session.error = { status: 403 } as any;
    const res = await GET(new NextRequest("http://x"), ctx("discord"));
    expect((res as any).status).toBe(403);
  });
});

describe("GET — roster + mappings", () => {
  it("returns connected=true + roster when a connection exists", async () => {
    const res = await GET(new NextRequest("http://x"), ctx("discord"));
    const json = await res.json();
    expect(json.connected).toBe(true);
    expect(json.creators).toHaveLength(1);
  });

  it("unknown platform ⇒ 400", async () => {
    const res = await GET(new NextRequest("http://x"), ctx("telegram"));
    expect(res.status).toBe(400);
  });
});

describe("PUT — upsert mapping", () => {
  it("maps a roster creator to a channel in the brand's OWN guild", async () => {
    const res = await PUT(
      body({ creatorUserId: "creatorA", channelId: "own-chan" }),
      ctx("discord"),
    );
    expect(res.status).toBe(200);
    expect(channelsLib.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignMessagingId: "msg-1",
        creatorUserId: "creatorA",
        channelId: "own-chan",
      }),
    );
  });

  it("INT-13: a NON-member creator ⇒ 403, no upsert", async () => {
    channelsLib.isCreator = false;
    const res = await PUT(
      body({ creatorUserId: "stranger", channelId: "chanX" }),
      ctx("discord"),
    );
    expect(res.status).toBe(403);
    expect(channelsLib.upsert).not.toHaveBeenCalled();
  });

  it("missing fields ⇒ 400", async () => {
    const res = await PUT(body({ creatorUserId: "creatorA" }), ctx("discord"));
    expect(res.status).toBe(400);
  });

  it("platform not connected ⇒ 404", async () => {
    store.messaging.length = 0; // no connection
    const res = await PUT(
      body({ creatorUserId: "creatorA", channelId: "c" }),
      ctx("discord"),
    );
    expect(res.status).toBe(404);
  });
});

describe("PUT — the channel id is guild/workspace scoped (cross-tenant write)", () => {
  it("ATTACK: a channel snowflake from ANOTHER tenant's guild ⇒ 400, no upsert", async () => {
    // The bot token is app-wide, so the bot is already in the victim's guild
    // and a send to `victim-chan` would succeed. The only thing that can stop
    // it is refusing to persist the mapping.
    const res = await PUT(
      body({ creatorUserId: "creatorA", channelId: "victim-chan" }),
      ctx("discord"),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Channel is not in this workspace",
    });
    expect(channelsLib.upsert).not.toHaveBeenCalled();
  });

  it("scopes the channel list to THIS connection's own guild + token", async () => {
    // The live env bot token wins when set (resolveDiscordBotToken); unset it
    // so this exercises the row's stored copy.
    vi.stubEnv("DISCORD_BOT_TOKEN", "");
    await PUT(
      body({ creatorUserId: "creatorA", channelId: "own-chan" }),
      ctx("discord"),
    );
    // Decrypted token, and the connection's OWN guildId — not a global list.
    expect(workspace.discordCalls).toEqual([["bot-token", "guild-own"]]);
  });

  it("ATTACK (Slack): a channel outside the connected workspace ⇒ 400, no upsert", async () => {
    store.messaging[0] = {
      id: "msg-slack",
      platform: "SLACK",
      campaign: { brandId: "brand-1", userId: "brand-1" },
      guildId: null,
      botAccessToken: null,
      slackBotToken: "enc:xoxb-1",
    };
    const res = await PUT(
      body({ creatorUserId: "creatorA", channelId: "C-victim" }),
      ctx("slack"),
    );
    expect(res.status).toBe(400);
    expect(channelsLib.upsert).not.toHaveBeenCalled();

    // ...and the workspace's own channel still maps.
    const ok = await PUT(
      body({ creatorUserId: "creatorA", channelId: "C-own" }),
      ctx("slack"),
    );
    expect(ok.status).toBe(200);
  });

  it("fail-closed: platform unreachable ⇒ 502, no upsert", async () => {
    workspace.throws = true;
    const res = await PUT(
      body({ creatorUserId: "creatorA", channelId: "own-chan" }),
      ctx("discord"),
    );
    expect(res.status).toBe(502);
    expect(channelsLib.upsert).not.toHaveBeenCalled();
  });

  it("fail-closed: half-connected row (no bot token) ⇒ 400, no upsert", async () => {
    store.messaging[0].botAccessToken = null;
    const res = await PUT(
      body({ creatorUserId: "creatorA", channelId: "own-chan" }),
      ctx("discord"),
    );
    expect(res.status).toBe(400);
    expect(channelsLib.upsert).not.toHaveBeenCalled();
  });

  it("the cheap ownership checks still run FIRST (no upstream call on a 403)", async () => {
    channelsLib.isCreator = false;
    const res = await PUT(
      body({ creatorUserId: "stranger", channelId: "own-chan" }),
      ctx("discord"),
    );
    expect(res.status).toBe(403);
    expect(workspace.discordCalls).toEqual([]);
  });
});

describe("DELETE — remove mapping", () => {
  it("removes a creator mapping", async () => {
    const res = await DELETE(body({ creatorUserId: "creatorA" }), ctx("discord"));
    expect(res.status).toBe(200);
    expect(channelsLib.remove).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignMessagingId: "msg-1",
        creatorUserId: "creatorA",
      }),
    );
  });

  it("F4 IDOR: a NON-member creatorId ⇒ 403, no remove (symmetric with PUT)", async () => {
    channelsLib.isCreator = false;
    const res = await DELETE(
      body({ creatorUserId: "stranger" }),
      ctx("discord"),
    );
    expect(res.status).toBe(403);
    expect(channelsLib.remove).not.toHaveBeenCalled();
  });

  it("missing creatorUserId ⇒ 400, no remove", async () => {
    const res = await DELETE(body({}), ctx("discord"));
    expect(res.status).toBe(400);
    expect(channelsLib.remove).not.toHaveBeenCalled();
  });

  it("platform not connected ⇒ 404, no remove", async () => {
    store.messaging.length = 0;
    const res = await DELETE(
      body({ creatorUserId: "creatorA" }),
      ctx("discord"),
    );
    expect(res.status).toBe(404);
    expect(channelsLib.remove).not.toHaveBeenCalled();
  });
});

// Undo the blank DISCORD_BOT_TOKEN stub even when an assertion fails.
afterEach(() => {
  vi.unstubAllEnvs();
});
