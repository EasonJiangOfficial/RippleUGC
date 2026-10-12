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
  deleteChannel,
  postChannelMessage,
  postChannelEmbed,
  DISCORD_FLAG_SUPPRESS_NOTIFICATIONS,
  addGuildMember,
  addGuildMemberRole,
  removeGuildMemberRole,
  removeGuildMember,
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
  /**
   * THE 400 THAT COULD NOT BE READ. Two production rows parked on
   * `unavailable: [HTTP 400] Discord is unreachable right now.` on 2026-08-24
   * and nobody could tell which 400 it was, because Discord's own sentence sat
   * in the error body and was thrown away. "Unreachable" is also simply false
   * for anything that reaches this branch: Discord answered.
   */
  it("quotes Discord's own explanation for a definite non-2xx", () => {
    const f = classifyDiscordError(
      new MessagingApiError("x", 400, {
        message: "Maximum number of channels in category reached",
        code: 30013,
      }),
    );
    expect(f).toMatchObject({ kind: "unavailable", status: 400 });
    expect(f.message).toBe("Maximum number of channels in category reached (code 30013)");
    expect(f.message).not.toContain("unreachable");
  });

  it("falls back rather than echoing a body that carries no message", () => {
    const html = classifyDiscordError(new MessagingApiError("x", 502, "<html>bad gateway</html>"));
    expect(html.message).toBe("Discord returned an error with no explanation.");
    // A network THROW is the one case that really is unreachable, and it keeps
    // saying so — the outcome there is genuinely unknown.
    expect(classifyDiscordError(new TypeError("fetch failed")).message).toContain("unreachable");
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

describe("removeGuildMemberRole — the revoke half", () => {
  it("DELETEs the member's role path with the bot token", async () => {
    fetchMock.mockResolvedValue(res(null, 204));
    const out = await removeGuildMemberRole("bot-token", "g1", "u1", "r1");

    expect(out.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/guilds/g1/members/u1/roles/r1`);
    expect(init.method).toBe("DELETE");
    expect(init.headers.Authorization).toBe("Bot bot-token");
  });

  it("reports a 403 as `forbidden`, never as a success", async () => {
    // The bot's own role sitting BELOW the role it is removing. Reporting this
    // as ok would let the reconciler believe a revoke landed when the person
    // still holds the role.
    fetchMock.mockResolvedValue(res({ message: "Missing Permissions" }, 403));
    const out = await removeGuildMemberRole("bot-token", "g1", "u1", "r1");
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("forbidden");
  });

  it("never throws — a network failure comes back as `unavailable`", async () => {
    fetchMock.mockRejectedValue(new Error("socket hang up"));
    const out = await removeGuildMemberRole("bot-token", "g1", "u1", "r1");
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("unavailable");
  });
});

describe("removeGuildMember — the free-tier kick", () => {
  it("DELETEs the member path (no role segment) with the bot token", async () => {
    fetchMock.mockResolvedValue(res(null, 204));
    expect(await removeGuildMember("bot-token", "g1", "u/1")).toEqual({ ok: true, value: null });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/guilds/g1/members/u%2F1`);
    expect(init.method).toBe("DELETE");
    expect(init.headers.Authorization).toBe("Bot bot-token");
    expect(init.headers["X-Audit-Log-Reason"]).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("sends an optional audit-log reason, URL-encoded", async () => {
    fetchMock.mockResolvedValue(res(null, 204));
    await removeGuildMember("bot-token", "g1", "u1", "Ripple: not linked by the deadline");
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers["X-Audit-Log-Reason"]).toBe("Ripple%3A%20not%20linked%20by%20the%20deadline");
    expect(init.headers.Authorization).toBe("Bot bot-token");
  });

  it("treats a 404 as already gone", async () => {
    fetchMock.mockResolvedValue(res({ code: 10007, message: "Unknown Member" }, 404));
    expect(await removeGuildMember("bot-token", "g1", "u1")).toEqual({ ok: true, value: null });
  });

  it("reports a 403 (no Kick Members, or role too low) as `forbidden`", async () => {
    fetchMock.mockResolvedValue(res({ message: "Missing Permissions" }, 403));
    const out = await removeGuildMember("bot-token", "g1", "u1");
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("forbidden");
  });

  it("surfaces a 429 with its wait and does not retry", async () => {
    fetchMock.mockResolvedValue(res({ retry_after: 2 }, 429));
    const out = await removeGuildMember("bot-token", "g1", "u1");
    if (out.ok) throw new Error("unreachable");
    expect(out.failure).toMatchObject({ kind: "rate_limited", retryAfterMs: 2000 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("⛔ THIS MODULE NEVER RETRIES AND NEVER SLEEPS", () => {
  it("makes exactly ONE request on a 429 and reports the wait instead of taking it", async () => {
    // The property the whole rate-limit design rests on. A retry loop in here
    // would be invisible to both callers (the membership cache TTL and the
    // sweep's persisted deadline) and would multiply the very requests the 429
    // is asking us to stop making.
    fetchMock.mockResolvedValue(res({ message: "You are being rate limited.", retry_after: 2.5 }, 429));

    const started = Date.now();
    const out = await addGuildMemberRole("bot-token", "g1", "u1", "r1");
    const elapsed = Date.now() - started;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("rate_limited");
    // 2.5 SECONDS from Discord -> 2500 ms. Reading it as ms is the classic bug.
    if (out.failure.kind !== "rate_limited") throw new Error("unreachable");
    expect(out.failure.retryAfterMs).toBe(2500);
    // It reported the wait; it did not serve it.
    expect(elapsed).toBeLessThan(2500);
  });

  it("does not retry a 500 either — one request, one classified failure", async () => {
    fetchMock.mockResolvedValue(res({ message: "boom" }, 500));
    const out = await createGuildChannel("bot-token", "g1", {
      name: "x",
      type: 0,
      permission_overwrites: [],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("unavailable");
  });
});

describe("addGuildMember — the automatic join", () => {
  it("PUTs with the BOT token in the header and the USER token in the body", async () => {
    // Both halves are required by Discord and each proves a different thing:
    // the header that our app is asking, the body that the person agreed.
    fetchMock.mockResolvedValue(res(null, 201));
    const out = await addGuildMember("bot-token", "g1", "u1", "user-access-token");

    expect(out.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${DISCORD_API}/guilds/g1/members/u1`);
    expect(init.method).toBe("PUT");
    expect(init.headers.Authorization).toBe("Bot bot-token");
    expect(JSON.parse(init.body as string)).toEqual({
      access_token: "user-access-token",
    });
  });

  it("treats an ALREADY-A-MEMBER 204 with an empty body as success", async () => {
    // Discord's PUT members is idempotent: 201 on a fresh join, 204 and NO
    // BODY when they are already in. Reading that as an error would tell a
    // member they failed to join a server they are standing in.
    fetchMock.mockResolvedValue(res(null, 204));
    const out = await addGuildMember("bot-token", "g1", "u1", "tok");
    expect(out.ok).toBe(true);
  });

  it("reports a 403 as `forbidden` — our bot is missing a permission", async () => {
    fetchMock.mockResolvedValue(
      res({ message: "Missing Permissions", code: 50013 }, 403),
    );
    const out = await addGuildMember("bot-token", "g1", "u1", "tok");
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("forbidden");
  });

  it("classifies a rate limit and a 5xx distinctly", async () => {
    fetchMock.mockResolvedValue(res({ retry_after: 2, global: false }, 429));
    const limited = await addGuildMember("bot-token", "g1", "u1", "tok");
    expect(limited.ok).toBe(false);
    if (limited.ok) throw new Error("unreachable");
    expect(limited.failure.kind).toBe("rate_limited");

    fetchMock.mockResolvedValue(res({ message: "server go boom" }, 502));
    const down = await addGuildMember("bot-token", "g1", "u1", "tok");
    expect(down.ok).toBe(false);
    if (down.ok) throw new Error("unreachable");
    expect(down.failure.kind).toBe("unavailable");
  });

  it("NEVER puts the user access token in a failure message", async () => {
    // The failure is built from Discord's RESPONSE. If it ever quoted our own
    // request body, one 400 would write a live OAuth token into a log.
    fetchMock.mockResolvedValue(res({ message: "Bad", code: 50035 }, 400));
    const out = await addGuildMember("bot-token", "g1", "u1", "SUPER-SECRET-TOKEN");
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(JSON.stringify(out.failure)).not.toContain("SUPER-SECRET-TOKEN");
  });

  it("never throws on a network failure", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNRESET"));
    const out = await addGuildMember("bot-token", "g1", "u1", "tok");
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("unavailable");
  });
});

describe("deleteChannel", () => {
  it("deletes exactly the encoded channel with a bounded request", async () => {
    fetchMock.mockResolvedValue(res({},200));
    expect(await deleteChannel("test-token", "channel/id")).toEqual({ok:true,value:true});
    expect(fetchMock).toHaveBeenCalledWith(`${DISCORD_API}/channels/channel%2Fid`, expect.objectContaining({method:"DELETE",signal:expect.any(AbortSignal)}));
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it("treats a deleted channel's 404 as complete", async () => {
    fetchMock.mockResolvedValue(res({code:10003,message:"Unknown Channel"},404));
    expect(await deleteChannel("test-token", "old")).toEqual({ok:true,value:true});
  });
  it("surfaces 429 and does not retry inside the transport", async () => {
    fetchMock.mockResolvedValue(res({retry_after:2,global:true},429));
    expect(await deleteChannel("test-token", "room")).toMatchObject({ok:false,failure:{kind:"rate_limited",retryAfterMs:2000,global:true}});
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("postChannelEmbed — the @silent send", () => {
  const body = () => JSON.parse(String(fetchMock.mock.calls[0][1].body));
  it("sends SUPPRESS_NOTIFICATIONS (1<<12) when silent, so a backfill pings no phone", async () => {
    fetchMock.mockResolvedValueOnce(res({ id: "m1" }));
    await postChannelEmbed("tok", "chan", { title: "t" }, "n1", { silent: true });
    expect(DISCORD_FLAG_SUPPRESS_NOTIFICATIONS).toBe(4096);
    expect(body().flags).toBe(4096);
    expect(body().allowed_mentions).toEqual({ parse: [] });
  });
  it("sends no flags by default, so the daily drop still notifies", async () => {
    fetchMock.mockResolvedValueOnce(res({ id: "m1" }));
    await postChannelEmbed("tok", "chan", { title: "t" }, "n1");
    expect(body().flags).toBeUndefined();
  });
});
