/**
 * lib/discord/rest — classification, and the one unit bug that matters.
 *
 * Discord's 429 body is `{ retry_after: <SECONDS, possibly fractional> }`.
 * Reading it as milliseconds turns a 750 ms backoff into 750 ms of hammering
 * a bucket that is already angry — so the seconds->ms conversion has its own
 * cases, including the fractional one.
 *
 * All HTTP is a MOCKED global fetch. Nothing here touches the real Discord API.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  retryAfterMs,
  classifyDiscordError,
  fetchGuildMember,
  listGuildMembers,
  createGuildChannel,
  postChannelMessage,
  postChannelEmbed,
  addGuildMemberRole,
  createMessageThread,
  postThreadMessage,
  fetchChannelMessage,
  VALID_THREAD_AUTO_ARCHIVE_DURATIONS,
  MAX_RETRY_AFTER_MS,
  DISCORD_API,
} from "../rest";
import { MessagingApiError } from "@/lib/messaging/http";

function res(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("retryAfterMs — Discord sends SECONDS, not milliseconds", () => {
  it("converts whole seconds", () => {
    expect(retryAfterMs({ retry_after: 3 })).toBe(3000);
  });
  it("converts a FRACTIONAL second, rounding up (never down to zero)", () => {
    expect(retryAfterMs({ retry_after: 0.75 })).toBe(750);
    expect(retryAfterMs({ retry_after: 0.0001 })).toBe(1);
  });
  it("accepts a stringified number (Discord has shipped both)", () => {
    expect(retryAfterMs({ retry_after: "2" })).toBe(2000);
  });
  it("falls back to a 1s floor on a missing / garbage value", () => {
    expect(retryAfterMs({})).toBe(1000);
    expect(retryAfterMs(null)).toBe(1000);
    expect(retryAfterMs({ retry_after: "soon" })).toBe(1000);
    expect(retryAfterMs({ retry_after: -5 })).toBe(1000);
  });
  it("passes through a real, long Discord retry-after UNCLAMPED", () => {
    // The bug this pins: a caller (e.g. a negative-membership cache TTL) must
    // see the FULL interval Discord asked for, not an early-truncated one —
    // truncating it makes the caller retry Discord before the real bucket
    // reset, which is the early-retry that compounds the rate-limit penalty.
    expect(retryAfterMs({ retry_after: 900 })).toBe(900_000); // 15 minutes
    expect(retryAfterMs({ retry_after: 1800 })).toBe(1_800_000); // 30 minutes
  });

  it("still clamps a garbled/hostile value at the sanity ceiling", () => {
    expect(retryAfterMs({ retry_after: 86_400 })).toBe(MAX_RETRY_AFTER_MS);
  });
});

describe("classifyDiscordError", () => {
  it("separates 401/403 (our bot is broken) from 404 (not found)", () => {
    expect(classifyDiscordError(new MessagingApiError("x", 401)).kind).toBe("unauthorized");
    expect(classifyDiscordError(new MessagingApiError("x", 403)).kind).toBe("forbidden");
    expect(classifyDiscordError(new MessagingApiError("x", 404)).kind).toBe("not_found");
  });
  it("carries the retry-after through a 429", () => {
    const f = classifyDiscordError(new MessagingApiError("x", 429, { retry_after: 1.5 }));
    expect(f.kind).toBe("rate_limited");
    if (f.kind !== "rate_limited") throw new Error("unreachable");
    expect(f.retryAfterMs).toBe(1500);
    expect(f.global).toBe(false);
  });

  it("distinguishes a GLOBAL 429 (whole token) from a route-scoped one", () => {
    const scoped = classifyDiscordError(
      new MessagingApiError("x", 429, { retry_after: 1, global: false }),
    );
    const global = classifyDiscordError(
      new MessagingApiError("x", 429, { retry_after: 1, global: true }),
    );
    if (scoped.kind !== "rate_limited" || global.kind !== "rate_limited") {
      throw new Error("unreachable");
    }
    expect(scoped.global).toBe(false);
    expect(global.global).toBe(true);
  });
  it("treats a 500 and a raw network error alike as 'unavailable'", () => {
    expect(classifyDiscordError(new MessagingApiError("x", 500)).kind).toBe("unavailable");
    expect(classifyDiscordError(new TypeError("fetch failed")).kind).toBe("unavailable");
  });
  it("never leaks a credential into the failure message", () => {
    const f = classifyDiscordError(
      new MessagingApiError("https://discord.com/api/v10/x responded 403: {}", 403),
    );
    expect(f.message).not.toContain("Bot ");
    expect(f.message).not.toMatch(/token/i);
  });
});

describe("fetchGuildMember", () => {
  it("sends the BOT authorization header and returns the member on 200", async () => {
    fetchMock.mockResolvedValueOnce(res({ user: { id: "222222222222222222" } }));
    const out = await fetchGuildMember("bot-tok", "111111111111111111", "222222222222222222");
    expect(out.ok).toBe(true);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/guilds/111111111111111111/members/222222222222222222`);
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bot bot-tok");
  });

  it("reports a 404 as not_found — the clean 'not a member' answer", async () => {
    fetchMock.mockResolvedValueOnce(res({ message: "Unknown Member" }, 404));
    const out = await fetchGuildMember("t", "111111111111111111", "222222222222222222");
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("not_found");
  });

  it("reports a 403 (missing SERVER MEMBERS intent) as forbidden, NOT as not_found", async () => {
    // This distinction is the whole point: a misconfigured bot must never be
    // reported to a creator as "you have not joined".
    fetchMock.mockResolvedValueOnce(res({ message: "Missing Access" }, 403));
    const out = await fetchGuildMember("t", "111111111111111111", "222222222222222222");
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("forbidden");
  });

  it("never throws on a network failure", async () => {
    fetchMock.mockRejectedValueOnce(new Error("ECONNRESET"));
    const out = await fetchGuildMember("t", "111111111111111111", "222222222222222222");
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("unavailable");
  });
});

describe("listGuildMembers", () => {
  it("clamps limit to Discord's max of 1000 and passes the after cursor", async () => {
    fetchMock.mockResolvedValueOnce(res([]));
    await listGuildMembers("t", "111111111111111111", { limit: 99999, after: "123" });
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("limit=1000");
    expect(url).toContain("after=123");
  });

  it("omits the cursor on the first page", async () => {
    fetchMock.mockResolvedValueOnce(res([]));
    await listGuildMembers("t", "111111111111111111");
    expect(String(fetchMock.mock.calls[0][0])).not.toContain("after=");
  });

  it("normalises a non-array body to an empty page instead of crashing", async () => {
    fetchMock.mockResolvedValueOnce(res({ message: "weird" }));
    const out = await listGuildMembers("t", "111111111111111111");
    expect(out).toEqual({ ok: true, value: [] });
  });
});

describe("createGuildChannel", () => {
  it("POSTs the payload as JSON with the bot header", async () => {
    fetchMock.mockResolvedValueOnce(res({ id: "999", name: "support-x-2222" }));
    const out = await createGuildChannel("bot-tok", "111111111111111111", {
      name: "support-x-2222",
      type: 0,
      permission_overwrites: [],
    });
    expect(out.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/guilds/111111111111111111/channels`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string).name).toBe("support-x-2222");
  });

  it("treats a 200 with no channel id as a failure, not a success", async () => {
    fetchMock.mockResolvedValueOnce(res({}));
    const out = await createGuildChannel("t", "111111111111111111", {
      name: "n",
      type: 0,
      permission_overwrites: [],
    });
    expect(out.ok).toBe(false);
  });

  it("classifies a 429 with its retry-after", async () => {
    fetchMock.mockResolvedValueOnce(res({ retry_after: 2.5 }, 429));
    const out = await createGuildChannel("t", "111111111111111111", {
      name: "n",
      type: 0,
      permission_overwrites: [],
    });
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("rate_limited");
    if (out.failure.kind !== "rate_limited") throw new Error("unreachable");
    expect(out.failure.retryAfterMs).toBe(2500);
  });
});

describe("postChannelMessage", () => {
  it("always sends allowed_mentions as an ALLOWLIST (no @everyone, no roles)", async () => {
    fetchMock.mockResolvedValueOnce(res({ id: "m1" }));
    await postChannelMessage("t", "999", "hi <@222222222222222222>", ["222222222222222222"]);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.allowed_mentions).toEqual({ parse: [], users: ["222222222222222222"] });
  });

  it("pings nobody when no user ids are passed", async () => {
    fetchMock.mockResolvedValueOnce(res({ id: "m1" }));
    await postChannelMessage("t", "999", "hello");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.allowed_mentions).toEqual({ parse: [], users: [] });
  });

  it("returns a failure rather than throwing when the bot cannot post", async () => {
    fetchMock.mockResolvedValueOnce(res({ message: "Missing Permissions" }, 403));
    const out = await postChannelMessage("t", "999", "hi");
    expect(out.ok).toBe(false);
  });
});

describe("postChannelEmbed — U3 (nonce + enforce_nonce + allowed_mentions)", () => {
  it("sends nonce, enforce_nonce:true, and allowed_mentions:{parse:[]} on every send", async () => {
    fetchMock.mockResolvedValueOnce(res({ id: "msg1" }));
    const out = await postChannelEmbed("t", "999", { title: "A trending video" }, "abc123");
    expect(out.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/channels/999/messages`);
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string);
    expect(body.nonce).toBe("abc123");
    expect(body.enforce_nonce).toBe(true);
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.embeds).toEqual([{ title: "A trending video" }]);
  });

  it("treats a 200 with no message id as a failure, not a success", async () => {
    fetchMock.mockResolvedValueOnce(res({}));
    const out = await postChannelEmbed("t", "999", { title: "x" }, "n1");
    expect(out.ok).toBe(false);
  });

  it("returns (not throws) a rate_limited failure with the retry-after on 429", async () => {
    fetchMock.mockResolvedValueOnce(res({ retry_after: 1.2, global: false }, 429));
    const out = await postChannelEmbed("t", "999", { title: "x" }, "n1");
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("rate_limited");
    if (out.failure.kind !== "rate_limited") throw new Error("unreachable");
    expect(out.failure.retryAfterMs).toBe(1200);
  });

  it("classifies 401/403/404 without throwing", async () => {
    for (const status of [401, 403, 404] as const) {
      fetchMock.mockResolvedValueOnce(res({ message: "x" }, status));
      const out = await postChannelEmbed("t", "999", { title: "x" }, "n1");
      if (out.ok) throw new Error("unreachable");
      expect(out.failure.kind).toBe(
        status === 401 ? "unauthorized" : status === 403 ? "forbidden" : "not_found",
      );
    }
  });
});

describe("createMessageThread — U3 (auto_archive_duration validity)", () => {
  it("accepts every documented auto_archive_duration value", () => {
    expect(VALID_THREAD_AUTO_ARCHIVE_DURATIONS).toEqual([60, 1440, 4320, 10080]);
  });

  it("POSTs the thread name (clamped to 100 chars) and a valid auto_archive_duration", async () => {
    fetchMock.mockResolvedValueOnce(res({ id: "thread1" }));
    const out = await createMessageThread("t", "999", "msg1", "a".repeat(150), 1440);
    expect(out.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/channels/999/messages/msg1/threads`);
    const body = JSON.parse(init.body as string);
    expect(body.name.length).toBe(100);
    expect(body.auto_archive_duration).toBe(1440);
  });

  it("throws (a programmer error, not a Discord failure) on an invalid auto_archive_duration", async () => {
    // @ts-expect-error — deliberately passing an invalid value to prove the guard fires.
    await expect(createMessageThread("t", "999", "msg1", "n", 90)).rejects.toThrow(
      /invalid auto_archive_duration/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a 200 with no thread id as a failure", async () => {
    fetchMock.mockResolvedValueOnce(res({}));
    const out = await createMessageThread("t", "999", "msg1", "n", 60);
    expect(out.ok).toBe(false);
  });

  it("classifies a 403 (guild-wide active-thread cap / missing perms) without throwing", async () => {
    fetchMock.mockResolvedValueOnce(res({ message: "Missing Permissions" }, 403));
    const out = await createMessageThread("t", "999", "msg1", "n", 60);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("forbidden");
  });
});

describe("postThreadMessage — U3", () => {
  it("sends nonce, enforce_nonce, and allowed_mentions:{parse:[]}", async () => {
    fetchMock.mockResolvedValueOnce(res({ id: "chunk1" }));
    await postThreadMessage("t", "thread1", "chunk text", "abc1230");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/channels/thread1/messages`);
    const body = JSON.parse(init.body as string);
    expect(body.content).toBe("chunk text");
    expect(body.nonce).toBe("abc1230");
    expect(body.enforce_nonce).toBe(true);
    expect(body.allowed_mentions).toEqual({ parse: [] });
  });

  it("classifies a 429 without throwing", async () => {
    fetchMock.mockResolvedValueOnce(res({ retry_after: 3 }, 429));
    const out = await postThreadMessage("t", "thread1", "x", "n");
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("rate_limited");
  });
});

describe("fetchChannelMessage — U3 (reconciliation read for an ambiguous send)", () => {
  it("GETs the message and returns its thread info if present", async () => {
    fetchMock.mockResolvedValueOnce(res({ id: "msg1", thread: { id: "thread1" } }));
    const out = await fetchChannelMessage("t", "999", "msg1");
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.value.id).toBe("msg1");
    expect(out.value.thread?.id).toBe("thread1");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/channels/999/messages/msg1`);
    expect(init.method).toBe("GET");
  });

  it("reports a 404 (message never landed) as not_found, not a thrown error", async () => {
    fetchMock.mockResolvedValueOnce(res({ message: "Unknown Message" }, 404));
    const out = await fetchChannelMessage("t", "999", "msg1");
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("not_found");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * `addGuildMemberRole` — owner 2026-08-14, *"an automation that assigns them an
 * editor role"*.
 */
describe("addGuildMemberRole", () => {
  it("PUTs to the member's role path with the bot token", async () => {
    fetchMock.mockResolvedValue(res(null, 204));
    const out = await addGuildMemberRole("bot-token", "g1", "u1", "r1");

    expect(out.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/guilds/g1/members/u1/roles/r1`);
    expect(init.method).toBe("PUT");
    expect(init.headers.Authorization).toBe("Bot bot-token");
  });

  it("reports a 403 as `forbidden` — an OPERATOR problem, not a member problem", async () => {
    // The realistic failure: the bot's own role sits BELOW the editor role in
    // the guild hierarchy. That must never be confused with "this person is not
    // in the guild" (`not_found`), which is a statement about the human.
    fetchMock.mockResolvedValue(res({ message: "Missing Permissions" }, 403));
    const out = await addGuildMemberRole("bot-token", "g1", "u1", "r1");
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("forbidden");
  });

  it("never throws — a network failure comes back as `unavailable`", async () => {
    fetchMock.mockRejectedValue(new Error("socket hang up"));
    const out = await addGuildMemberRole("bot-token", "g1", "u1", "r1");
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("unavailable");
  });
});

describe("postChannelMessage — the optional nonce", () => {
  it("sends NO nonce by default, so every existing call site is byte-identical", async () => {
    fetchMock.mockResolvedValue(res({ id: "m1" }));
    await postChannelMessage("bot-token", "c1", "hi");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).not.toHaveProperty("nonce");
    expect(body).not.toHaveProperty("enforce_nonce");
    // The mention allowlist is unconditional and unchanged.
    expect(body.allowed_mentions).toEqual({ parse: [], users: [] });
  });

  it("sends `enforce_nonce` WITH the nonce, so Discord itself rejects a repeat", async () => {
    fetchMock.mockResolvedValue(res({ id: "m1" }));
    await postChannelMessage("bot-token", "c1", "hi", ["u1"], "wr_1");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.nonce).toBe("wr_1");
    expect(body.enforce_nonce).toBe(true);
    // A nonce must not quietly disable the mention allowlist.
    expect(body.allowed_mentions).toEqual({ parse: [], users: ["u1"] });
  });
});
