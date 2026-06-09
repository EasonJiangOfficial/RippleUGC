/**
 * Route tests: /api/brand/messaging/[platform]/channels — the brand-only,
 * IDOR-safe per-creator channel mapping (R1, R4).
 *
 * Covers test-matrix E27 / INT-13: brand-auth only (a creator gets 403 via
 * requireBrandSession), a brand can only map creators in ITS OWN roster, and a
 * PUT/DELETE only touches a connection owned by the caller's brand.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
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
  // A Discord connection owned by brand-1's master campaign.
  store.messaging.push({
    id: "msg-1",
    platform: "DISCORD",
    campaign: { brandId: "brand-1", userId: "brand-1" },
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
  it("maps a roster creator to a channel", async () => {
    const res = await PUT(
      body({ creatorUserId: "creatorA", channelId: "chanA" }),
      ctx("discord"),
    );
    expect(res.status).toBe(200);
    expect(channelsLib.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignMessagingId: "msg-1",
        creatorUserId: "creatorA",
        channelId: "chanA",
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
