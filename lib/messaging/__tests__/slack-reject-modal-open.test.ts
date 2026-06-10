/**
 * openSlackRejectModal — the dispatcher helper the Slack webhook calls when a
 * Reject button is clicked.
 *
 * Proves with a REAL provider (mocked fetch only):
 *   - the brand's Slack bot token is resolved off the post's messaging-source
 *     campaign and DECRYPTED (lib/encrypt) before the views.open call;
 *   - views.open receives the button's trigger_id and a modal whose
 *     private_metadata round-trips { postId, channelId } (the channel-binding
 *     key) and whose input block is the optional ≤1000-char reason;
 *   - EVERY failure (no trigger_id, missing post, already decided, Slack not
 *     connected, views.open API error) returns { opened: false } and never
 *     throws — the route falls back to a reasonless rejection.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const store = vi.hoisted(() => ({
  posts: new Map<string, any>(),
  messaging: new Map<string, any>(), // key: `${campaignId}:${platform}`
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: any) => {
        const p = store.posts.get(where.id);
        return p ? { ...p } : null;
      }),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    campaign: {
      findUnique: vi.fn(async ({ where }: any) =>
        where.id === "camp-1" ? { id: "camp-1", brandId: null } : null,
      ),
      findFirst: vi.fn(async () => null),
    },
    campaignMessaging: {
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.campaignId_platform.campaignId}:${where.campaignId_platform.platform}`;
        return store.messaging.get(key) ?? null;
      }),
      findMany: vi.fn(async () => []),
    },
    approvalRecord: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    postTarget: { updateMany: vi.fn(async () => ({ count: 0 })) },
    creatorApprovalChannel: { findUnique: vi.fn(async () => null) },
    video: { findUnique: vi.fn(async () => null) },
  },
}));

const decryptSpy = vi.hoisted(() => vi.fn((s: string) => `decrypted(${s})`));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => decryptSpy(s) }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: vi.fn(async () => {}) } }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async () => "https://signed.example/v.mp4",
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: vi.fn(async () => ({ outboxId: "x", deduped: false })),
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));

import { openSlackRejectModal } from "@/lib/messaging";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock = vi.fn();

beforeEach(() => {
  store.posts.clear();
  store.messaging.clear();
  decryptSpy.mockClear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);

  store.posts.set("post-1", {
    id: "post-1",
    status: "PENDING_APPROVAL",
    campaignId: "camp-1",
  });
  store.messaging.set("camp-1:SLACK", {
    slackBotToken: "enc-xoxb-cipher",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("openSlackRejectModal — happy path", () => {
  it("decrypts the bot token and calls views.open with trigger_id + modal + private_metadata", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));

    const res = await openSlackRejectModal("post-1", "trig-9", "C-CREATOR-A");
    expect(res).toEqual({ opened: true });

    // Token was decrypted via lib/encrypt before use.
    expect(decryptSpy).toHaveBeenCalledWith("enc-xoxb-cipher");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://slack.com/api/views.open");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer decrypted(enc-xoxb-cipher)",
    );

    const payload = JSON.parse(init.body as string);
    expect(payload.trigger_id).toBe("trig-9");
    expect(payload.view.type).toBe("modal");
    expect(payload.view.callback_id).toBe("reject_post_modal");
    expect(payload.view.title.text).toBe("Reject post");
    expect(payload.view.submit.text).toBe("Reject");

    // private_metadata round-trips postId + the channel-binding channel.
    expect(JSON.parse(payload.view.private_metadata)).toEqual({
      postId: "post-1",
      channelId: "C-CREATOR-A",
    });

    // One OPTIONAL multiline reason input, ≤ 1000 chars.
    const block = payload.view.blocks[0];
    expect(block.type).toBe("input");
    expect(block.optional).toBe(true);
    expect(block.element).toMatchObject({
      type: "plain_text_input",
      action_id: "reason",
      multiline: true,
      max_length: 1000,
    });
  });

  it("omits channelId from private_metadata when the button payload had none", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await openSlackRejectModal("post-1", "trig-9", undefined);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(JSON.parse(payload.view.private_metadata)).toEqual({ postId: "post-1" });
  });
});

describe("openSlackRejectModal — failure → { opened: false }, never throws", () => {
  it("no trigger_id", async () => {
    const res = await openSlackRejectModal("post-1", undefined, "C-1");
    expect(res.opened).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("missing post", async () => {
    const res = await openSlackRejectModal("ghost", "trig-9", "C-1");
    expect(res.opened).toBe(false);
    expect(res.error).toMatch(/not found/i);
  });

  it("already-decided post", async () => {
    store.posts.set("post-1", { id: "post-1", status: "REJECTED", campaignId: "camp-1" });
    const res = await openSlackRejectModal("post-1", "trig-9", "C-1");
    expect(res.opened).toBe(false);
    expect(res.error).toMatch(/already REJECTED/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Slack not connected (no integration / no token)", async () => {
    store.messaging.clear();
    const res = await openSlackRejectModal("post-1", "trig-9", "C-1");
    expect(res.opened).toBe(false);
    expect(res.error).toMatch(/not connected/i);
  });

  it("views.open API error (e.g. expired trigger_id) is caught", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ ok: false, error: "expired_trigger_id" }),
    );
    const res = await openSlackRejectModal("post-1", "trig-9", "C-1");
    expect(res.opened).toBe(false);
    expect(res.error).toMatch(/expired_trigger_id/);
  });

  it("an undecryptable token is caught", async () => {
    decryptSpy.mockImplementationOnce(() => {
      throw new Error("bad ciphertext");
    });
    const res = await openSlackRejectModal("post-1", "trig-9", "C-1");
    expect(res.opened).toBe(false);
    expect(res.error).toMatch(/bad ciphertext/);
  });
});
