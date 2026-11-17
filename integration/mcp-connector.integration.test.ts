import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
import { NextRequest } from "next/server";

/**
 * U8 — the MCP connector end to end, in process, against the sealed QA lane's
 * REAL Postgres and REAL Redis (docs/plans/mcp-connector-spec.md §8 U8, §9.3).
 *
 * Every route handler runs as shipped: authorize, decision, token, revoke and
 * /api/mcp, and through /api/mcp the real posts handlers. Only four seams that
 * exist solely inside a Next request are replaced:
 *   - `getServerSession`: the BROWSER session, set only around the decision
 *     POST and browser review GET. Elsewhere it is null, so an MCP path that leans on a browser
 *     session instead of the actor shows up as a failure here.
 *   - `next/headers`: an empty cookie jar (outside a request `cookies()` throws).
 *   - `next/server` `after`: the callbacks are captured and run by the test.
 *   - `@/lib/prisma`: bound to the lane DB through the same guard as every
 *     other integration file.
 * The code-reuse tombstone is a Lua script (GETDEL, cjson, KEEPTTL) plus a
 * `SET … EX … GET`; this file is the proof those run on the lane's Redis.
 */
vi.mock("@/lib/prisma", async () => {
  const { makeTestPrisma } = await import("./db");
  return { prisma: makeTestPrisma() };
});
const browser = vi.hoisted(() => ({ session: null as null | { user: { id: string; email: string }; expires: string }, after: [] as Array<() => unknown> }));
vi.mock("next-auth", async () => ({
  ...(await vi.importActual<typeof import("next-auth")>("next-auth")),
  getServerSession: async () => browser.session,
}));
vi.mock("next/headers", () => {
  const jar = { get: () => undefined, getAll: () => [], has: () => false, set: () => undefined, delete: () => undefined };
  const hdrs = new Headers();
  return {
    cookies: () => Object.assign(Promise.resolve(jar), jar),
    headers: () => Object.assign(Promise.resolve(hdrs), { get: (k: string) => hdrs.get(k), has: (k: string) => hdrs.has(k) }),
  };
});
vi.mock("next/server", async () => ({
  ...(await vi.importActual<typeof import("next/server")>("next/server")),
  after: (cb: () => unknown) => { browser.after.push(cb); },
}));

import { sharedRedis } from "@/lib/rate-limit";
import { invalidateSettingsCache } from "@/lib/site-settings";
import { GET as authorizeGET } from "@/app/api/mcp-oauth/authorize/route";
import { POST as decisionPOST } from "@/app/api/mcp-oauth/decision/route";
import { POST as tokenPOST } from "@/app/api/mcp-oauth/token/route";
import { POST as mcpPOST } from "@/app/api/mcp/route";
import { GET as reviewGET } from "@/app/api/posts/mcp-review/route";
import { POST as createPost } from "@/app/api/posts/route";
import { deleteStorageObject, uploadBuffer } from "@/lib/storage";

const db = makeTestPrisma();
const ISSUER = process.env.MCP_ISSUER ?? "";
const RESOURCE = `${ISSUER}/api/mcp`;
const CLIENT_ID = "https://claude.ai/oauth/ripple-u8-integration";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const uniq = () => `${process.pid}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
const userIds: string[] = [];

interface Creator { userId: string; email: string; accountId: string; videoId: string; campaignId: string }

/** A PRO creator with a postable Instagram account bound to a live deal, and one video. */
async function creator(): Promise<Creator> {
  const email = `mcp-u8-${uniq()}@integration.test`;
  const user = await db.user.create({ data: {
    email, name: "MCP U8", role: "CREATOR", plan: "PRO", emailVerified: true,
    stripeSubscriptionId: `sub_u8_${uniq()}`, trialDecisionMade: true, timezone: "America/New_York",
  } });
  userIds.push(user.id);
  const campaign = await db.campaign.create({ data: { userId: user.id, name: `U8 deal ${uniq()}` } });
  const account = await db.connectedAccount.create({ data: {
    userId: user.id, platform: "INSTAGRAM", provider: "META_DIRECT", platformUserId: `u8-${uniq()}`,
    username: "u8_ig", accessToken: "u8-fixture-not-a-real-token", campaignId: campaign.id,
  } });
  const video = await db.video.create({ data: {
    userId: user.id, filename: "u8.mp4", storagePath: `videos/u8/${uniq()}.mp4`, sizeBytes: BigInt(1024), mimeType: "video/mp4", durationSec: 3,
  } });
  return { userId: user.id, email, accountId: account.id, videoId: video.id, campaignId: campaign.id };
}

async function setMode(mode: "OFF" | "ADMIN" | "ALL") {
  await db.siteSettings.upsert({ where: { id: "default" }, create: { id: "default", mcpConnectorMode: mode }, update: { mcpConnectorMode: mode } });
  invalidateSettingsCache();
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** authorize → decision; returns the code and the verifier. */
async function authorizeAndApprove(c: Creator, write = true, state = "st-1") {
  const { verifier, challenge } = pkce();
  const url = new URL(`${ISSUER}/api/mcp-oauth/authorize`);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: CLIENT_ID, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state, resource: RESOURCE, scope: "ripple:read ripple:write" })) url.searchParams.set(k, v);
  const az = await authorizeGET(new Request(url));
  expect(az.status).toBe(302);
  const location = new URL(az.headers.get("location")!);
  expect(location.origin + location.pathname).toBe(`${ISSUER}/connect/ai`);
  const rid = location.searchParams.get("req")!;
  expect(az.headers.get("set-cookie")).toContain(`mcp_ar=${rid}`);
  browser.session = { user: { id: c.userId, email: c.email }, expires: "2099-01-01T00:00:00.000Z" };
  try {
    const dc = await decisionPOST(new Request(`${ISSUER}/api/mcp-oauth/decision`, {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/json", cookie: `mcp_ar=${rid}` },
      body: JSON.stringify({ rid, approve: true, write }),
    }));
    expect(dc.status).toBe(200);
    const redirectTo = new URL((await dc.json()).redirectTo);
    expect(redirectTo.searchParams.get("state")).toBe(state);
    expect(redirectTo.searchParams.get("iss")).toBe(ISSUER);
    return { code: redirectTo.searchParams.get("code")!, verifier };
  } finally { browser.session = null; }
}

function token(params: Record<string, string>) {
  return tokenPOST(new Request(`${ISSUER}/api/mcp-oauth/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString(),
  }));
}
const exchange = (code: string, verifier: string) => token({ grant_type: "authorization_code", code, client_id: CLIENT_ID, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE });
const refresh = (rt: string) => token({ grant_type: "refresh_token", refresh_token: rt, client_id: CLIENT_ID });

async function connect(c: Creator, write = true) {
  const { code, verifier } = await authorizeAndApprove(c, write);
  const res = await exchange(code, verifier);
  expect(res.status).toBe(200);
  return (await res.json()) as { access_token: string; refresh_token: string; scope: string };
}

let rpcId = 0;
async function mcp(accessToken: string, method: string, params: Record<string, unknown> = {}) {
  const res = await mcpPOST(new Request(RESOURCE, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  }));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}
async function tool(accessToken: string, name: string, args: Record<string, unknown>) {
  const r = await mcp(accessToken, "tools/call", { name, arguments: args });
  expect(r.status).toBe(200);
  const result = r.body.result as { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] };
  return { isError: result.isError === true, data: result.structuredContent ?? {}, text: result.content?.[0]?.text ?? "" };
}

/** now + days, at 10:00 New York time, written with an explicit -05:00 / -04:00 offset. */
function offsetTime(days: number): string {
  const d = new Date(Date.now() + days * 86400_000);
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" }).formatToParts(d).find(p => p.type === "timeZoneName")!.value.replace("GMT", "");
  return `${ymd}T10:00:00${offset}`;
}

beforeAll(async () => {
  expect(ISSUER, "MCP_ISSUER must come from scripts/qa/infra/env.sh").toMatch(/^http:\/\/localhost:\d+$/);
  // The real CIMD cache path (spec §9.4 setup): a fresh document, no live fetch.
  await sharedRedis().set(`mcp:cimd:${sha(CLIENT_ID)}`, JSON.stringify({ doc: { client_id: CLIENT_ID, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", client_name: "U8" }, fetchedAt: Date.now() }), "EX", 3600);
  await setMode("ALL");
});

afterAll(async () => {
  await db.emailOutbox.deleteMany({ where: { to: { contains: "@integration.test" }, subject: { contains: "connected to your RippleUGC" } } }).catch(() => undefined);
  for (const id of userIds) await db.user.delete({ where: { id } }).catch(() => undefined);
  await setMode("OFF");
  await sharedRedis().quit().catch(() => undefined);
  await db.$disconnect();
});

describe("MCP connector U8 — sealed QA lane, real Postgres + Redis", () => {
  it("records the lane Redis version the Lua tombstone runs on", async () => {
    const info = await sharedRedis().info("server");
    const version = /redis_version:(\S+)/.exec(info)?.[1];
    console.info(`[U8] lane Redis redis_version=${version}`);
    // GETDEL and SET … GET need >= 6.2; cjson and KEEPTTL are in every 6.x+.
    const [major, minor] = (version ?? "0.0").split(".").map(Number);
    expect(major > 6 || (major === 6 && minor >= 2)).toBe(true);
  });

  it("full flow: authorize → decision → token (PKCE) → tools/list → schedule → list → cancel → refresh → reuse after 60 s → revoked → 401", async () => {
    const c = await creator();
    browser.after.length = 0;
    const { code, verifier } = await authorizeAndApprove(c);
    const tok = await exchange(code, verifier);
    expect(tok.status).toBe(200);
    expect(tok.headers.get("cache-control")).toBe("no-store");
    const pair = await tok.json();
    expect(pair).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "ripple:read ripple:write" });
    expect(pair.access_token).toMatch(/^rmcp_at_[A-Za-z0-9_-]{43}$/);
    expect(pair.refresh_token).toMatch(/^rmcp_rt_[A-Za-z0-9_-]{43}$/);
    const grant = await db.mcpGrant.findFirstOrThrow({ where: { userId: c.userId } });
    expect(grant).toMatchObject({ clientId: CLIENT_ID, clientKind: "claude", resource: RESOURCE, revokedAt: null });
    // Raw tokens are never stored: only their sha256 behind the unique index.
    expect(await db.mcpToken.count({ where: { grantId: grant.id, tokenHash: { in: [sha(pair.access_token), sha(pair.refresh_token)] } } })).toBe(2);
    // SR-16: the new-connection mail is queued after the response, never inside it.
    expect(browser.after.length).toBe(1);
    await Promise.all(browser.after.map(cb => cb()));
    expect(await db.emailOutbox.count({ where: { to: c.email, subject: { contains: "connected to your RippleUGC" } } })).toBe(1);

    const list = await mcp(pair.access_token, "tools/list");
    expect(list.status).toBe(200);
    const names = (list.body.result.tools as { name: string }[]).map(t => t.name);
    for (const n of ["get_me", "list_posts", "schedule_post", "cancel_post"]) expect(names).toContain(n);

    const scheduledAt = offsetTime(2);
    const scheduled = await tool(pair.access_token, "schedule_post", { videoId: c.videoId, accountIds: [c.accountId], scheduledAt, caption: "U8 flow", idempotencyKey: "u8-flow" });
    expect(scheduled.isError, scheduled.text).toBe(false);
    expect(scheduled.data).toMatchObject({ status: "SCHEDULED", replay: false });
    const postId = String(scheduled.data.postId);
    const row = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    expect(row.userId).toBe(c.userId);
    expect(row.scheduledAt.toISOString()).toBe(new Date(scheduledAt).toISOString());
    expect(row.publishJobId).toBeTruthy();

    const listed = await tool(pair.access_token, "list_posts", {});
    expect(listed.isError, listed.text).toBe(false);
    expect((listed.data.posts as { id: string }[]).map(p => p.id)).toContain(postId);

    const cancelled = await tool(pair.access_token, "cancel_post", { postId });
    expect(cancelled.isError, cancelled.text).toBe(false);
    expect(cancelled.data).toMatchObject({ postId, status: "CANCELLED", alreadyCancelled: false });
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).status).toBe("CANCELLED");
    expect(await db.video.count({ where: { id: c.videoId } })).toBe(1);

    // Rotation: a new pair; the old access token keeps working until expiry.
    const r1 = await refresh(pair.refresh_token);
    expect(r1.status).toBe(200);
    const pair2 = await r1.json();
    expect(pair2.refresh_token).not.toBe(pair.refresh_token);
    expect((await mcp(pair2.access_token, "tools/list")).status).toBe(200);

    // The old refresh token, reused after the 60 s grace: the grant is revoked.
    await db.mcpToken.update({ where: { tokenHash: sha(pair.refresh_token) }, data: { usedAt: new Date(Date.now() - 61_000) } });
    const reuse = await refresh(pair.refresh_token);
    expect(reuse.status).toBe(400);
    expect(await reuse.json()).toEqual({ error: "invalid_grant" });
    const revoked = await db.mcpGrant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(revoked.revokedReason).toBe("refresh_reuse");
    expect(revoked.revokedAt).not.toBeNull();
    expect(await db.mcpToken.count({ where: { grantId: grant.id } })).toBe(0);

    const dead = await mcp(pair2.access_token, "tools/list");
    expect(dead.status).toBe(401);
    expect(dead.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/api/mcp", scope="ripple:read ripple:write"`);
    expect((await refresh(pair2.refresh_token)).status).toBe(400);
  });

  it("SR-18: two parallel redemptions of one code — one claim, the reuse revokes the grant (5 rounds)", async () => {
    const c = await creator();
    const outcomes: string[] = [];
    for (let round = 0; round < 5; round++) {
      const { code, verifier } = await authorizeAndApprove(c, true, `race-${round}`);
      const before = await db.mcpGrant.count({ where: { userId: c.userId } });
      const results = await Promise.all([exchange(code, verifier), exchange(code, verifier)]);
      const statuses = results.map(r => r.status).sort();
      const bodies = await Promise.all(results.map(r => r.json()));
      // Exactly one request claimed the code: one grant row, never two.
      const grants = await db.mcpGrant.findMany({ where: { userId: c.userId }, orderBy: { createdAt: "desc" } });
      expect(grants.length - before).toBe(1);
      const g = grants[0];
      // The loser replayed the code, so the grant is revoked and its tokens gone.
      expect(g.revokedReason).toBe("code_reuse");
      expect(await db.mcpToken.count({ where: { grantId: g.id } })).toBe(0);
      // At most one 200; every non-200 is invalid_grant.
      expect(statuses.filter(s => s === 200).length).toBeLessThanOrEqual(1);
      for (const b of bodies) if (!("access_token" in b)) expect(b).toEqual({ error: "invalid_grant" });
      // A token the winner did receive is dead.
      for (const b of bodies) if ("access_token" in b) expect((await mcp(b.access_token, "tools/list")).status).toBe(401);
      outcomes.push(statuses.join("/"));
    }
    console.info(`[U8] parallel code redemption statuses per round: ${outcomes.join(", ")}`);

    // Sequential replay: the winner holds a working pair until the loser arrives.
    const { code, verifier } = await authorizeAndApprove(c, true, "seq");
    const win = await exchange(code, verifier);
    expect(win.status).toBe(200);
    const pair = await win.json();
    expect((await mcp(pair.access_token, "tools/list")).status).toBe(200);
    const lose = await exchange(code, verifier);
    expect(lose.status).toBe(400);
    expect(await lose.json()).toEqual({ error: "invalid_grant" });
    const g = await db.mcpGrant.findFirstOrThrow({ where: { userId: c.userId }, orderBy: { createdAt: "desc" } });
    expect(g.revokedReason).toBe("code_reuse");
    expect((await mcp(pair.access_token, "tools/list")).status).toBe(401);
  });

  it("SR-19: two parallel refreshes of one token — one claim, the other takes the grace path", async () => {
    const c = await creator();
    const pair = await connect(c);
    const grant = await db.mcpGrant.findFirstOrThrow({ where: { userId: c.userId } });
    const results = await Promise.all([refresh(pair.refresh_token), refresh(pair.refresh_token)]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    const pairs = await Promise.all(results.map(r => r.json()));
    expect(new Set(pairs.map(p => p.refresh_token)).size).toBe(2);
    const old = await db.mcpToken.findUniqueOrThrow({ where: { tokenHash: sha(pair.refresh_token) } });
    expect(old.usedAt).not.toBeNull();
    expect((await db.mcpGrant.findUniqueOrThrow({ where: { id: grant.id } })).revokedAt).toBeNull();
    // One original pair plus one pair per successful refresh.
    expect(await db.mcpToken.count({ where: { grantId: grant.id, kind: "REFRESH" } })).toBe(3);
    for (const p of pairs) expect((await mcp(p.access_token, "tools/list")).status).toBe(200);
  });

  it("two parallel identical schedule_post calls create one ScheduledPost and one BatchOperation", async () => {
    const c = await creator();
    const pair = await connect(c);
    const args = { videoId: c.videoId, accountIds: [c.accountId], scheduledAt: offsetTime(3), caption: "U8 twin", idempotencyKey: "u8-twin" };
    const [a, b] = await Promise.all([tool(pair.access_token, "schedule_post", args), tool(pair.access_token, "schedule_post", args)]);
    console.info(`[U8] parallel creates: ${JSON.stringify([a.isError ? a.text : a.data.replay, b.isError ? b.text : b.data.replay])}`);
    expect(await db.scheduledPost.count({ where: { userId: c.userId, videoId: c.videoId } })).toBe(1);
    const grant = await db.mcpGrant.findFirstOrThrow({ where: { userId: c.userId } });
    expect(await db.batchOperation.count({ where: { userId: c.userId, batchRunId: `mcp_${grant.id}` } })).toBe(1);
    // At least one of the two reports the post; a loser is a replay or the in-flight retry text.
    expect([a, b].some(r => !r.isError)).toBe(true);
    for (const r of [a, b]) if (r.isError) expect(r.text).toMatch(/same idempotencyKey|Already being created/);
    const post = await db.scheduledPost.findFirstOrThrow({ where: { userId: c.userId } });
    // A later identical call is a replay of the same row.
    const again = await tool(pair.access_token, "schedule_post", args);
    expect(again.isError, again.text).toBe(false);
    expect(again.data).toMatchObject({ postId: post.id, replay: true });
    await tool(pair.access_token, "cancel_post", { postId: post.id });
  });

  it("TikTok review reuses uploaded media and confirms the selected targets exactly once", async () => {
    const c = await creator();
    await db.user.update({ where: { id: c.userId }, data: { plan: "LITE" } });
    await db.campaign.update({ where: { id: c.campaignId }, data: { defaultHashtags: "#u8campaign" } });
    const stranger = await creator();
    const pair = await connect(c);
    const tt = await db.connectedAccount.create({ data: {
      userId: c.userId, platform: "TIKTOK", provider: "TIKTOK_DIRECT", platformUserId: `u8-tt-${uniq()}`,
      username: "u8_tt", accessToken: "u8-fixture-not-a-real-token", campaignId: c.campaignId,
    } });
    const args = {
      videoId: c.videoId, dealId: c.campaignId, accountIds: [tt.id, c.accountId], scheduledAt: offsetTime(3),
      caption: "U8 TikTok review", idempotencyKey: "u8-tt-twin",
    };
    const [first, retry] = await Promise.all([
      tool(pair.access_token, "schedule_post", args),
      tool(pair.access_token, "schedule_post", { ...args, accountIds: [...args.accountIds].reverse() }),
    ]);
    expect(first.isError, first.text).toBe(false);
    expect(retry.isError, retry.text).toBe(false);
    expect(first.data).toEqual(retry.data);
    expect(first.data).toMatchObject({ requiresReview: true });
    const reviewId = new URL(String(first.data.reviewUrl)).searchParams.get("review");
    expect(reviewId).toMatch(/^[a-f0-9]{64}$/);
    const key = `mcp:post-review:${reviewId}`;
    const { storagePath } = await db.video.findUniqueOrThrow({ where: { id: c.videoId } });
    let objectUploaded = false;

    try {
      const stored = await sharedRedis().get(key);
      expect(stored).not.toBeNull();
      expect(await sharedRedis().ttl(key)).toBeGreaterThan(0);
      expect(await db.scheduledPost.count({ where: { userId: c.userId } })).toBe(0);
      expect(await db.batchOperation.count({ where: { userId: c.userId } })).toBe(0);
      const get = () => reviewGET(new NextRequest(`${ISSUER}/api/posts/mcp-review?review=${reviewId}`));
      expect((await get()).status).toBe(401);
      browser.session = { user: { id: stranger.userId, email: stranger.email }, expires: "2099-01-01T00:00:00.000Z" };
      expect((await get()).status).toBe(404);
      browser.session = { user: { id: c.userId, email: c.email }, expires: "2099-01-01T00:00:00.000Z" };
      const review = await get();
      expect(review.status).toBe(200);
      expect(await review.json()).toMatchObject({ id: reviewId, video: { id: c.videoId, previewUrl: expect.stringMatching(/^https?:\/\//) }, campaignDefaultHashtags: "#u8campaign", accountIds: [...args.accountIds].sort() });
      const confirm = () => createPost(new NextRequest(`${ISSUER}/api/posts`, {
        method: "POST",
        body: JSON.stringify({
          mcpReviewId: reviewId,
          videoId: c.videoId,
          campaignId: c.campaignId,
          accountIds: [tt.id, c.accountId],
          scheduledAt: new Date(args.scheduledAt).toISOString(),
          description: args.caption,
          creatorRequireApproval: true,
          tiktokSettings: {
            [tt.id]: {
              privacyLevel: "SELF_ONLY", allowComment: false, allowDuet: false,
              allowStitch: false, disclosureEnabled: false, isBrandOrganic: false, isBrandedContent: false,
            },
          },
        }),
      }));
      const noObject = await confirm();
      expect(noObject.status, await noObject.text()).toBe(409);
      await uploadBuffer(storagePath, Buffer.from("qa-only storage readiness fixture"), "video/mp4");
      objectUploaded = true;
      await db.connectedAccount.update({ where: { id: tt.id }, data: { campaignId: null } });
      const moved = await confirm();
      expect(moved.status, await moved.text()).toBe(404);
      expect(await db.scheduledPost.count({ where: { userId: c.userId } })).toBe(0);
      await db.connectedAccount.update({ where: { id: tt.id }, data: { campaignId: c.campaignId } });

      const parallel = await Promise.all([confirm(), confirm()]);
      expect(parallel.map((response) => response.status)).toContain(201);
      expect(parallel.every((response) => [200, 201, 409].includes(response.status))).toBe(true);
      const [post] = await db.scheduledPost.findMany({ where: { userId: c.userId }, include: { targets: true } });
      expect(await db.scheduledPost.count({ where: { userId: c.userId } })).toBe(1);
      expect(post).toMatchObject({ status: "PENDING_APPROVAL", videoId: c.videoId, campaignId: c.campaignId, publishJobId: null });
      expect(post.targets.map((target) => target.connectedAccountId).sort()).toEqual([...args.accountIds].sort());
      expect(post.targets.find((target) => target.connectedAccountId === tt.id)?.tiktokPrivacyLevel).toBe("SELF_ONLY");
      const replay = await confirm();
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ id: post.id, idempotentReplay: true });

      await db.video.update({ where: { id: c.videoId }, data: { clipsDeletedAt: new Date() } });
      expect((await get()).status).toBe(404);
    } finally {
      browser.session = null;
      await sharedRedis().del(key);
      if (objectUploaded) await deleteStorageObject(storagePath);
    }
  });

  it("mode OFF: refresh still mints a pair, /api/mcp answers 503, ALL restores access", async () => {
    const c = await creator();
    const pair = await connect(c);
    try {
      await setMode("OFF");
      const r = await refresh(pair.refresh_token);
      expect(r.status).toBe(200);
      const next = await r.json();
      expect(next.access_token).toMatch(/^rmcp_at_/);
      const off = await mcp(next.access_token, "tools/list");
      expect(off.status).toBe(503);
      expect(off.body).toEqual({ error: "temporarily_unavailable" });
      // The code exchange is gated in OFF too.
      const blocked = await exchange("rmcp_ac_" + "a".repeat(43), "b".repeat(43));
      expect(blocked.status).toBe(503);
      await setMode("ALL");
      expect((await mcp(next.access_token, "tools/list")).status).toBe(200);
    } finally { await setMode("ALL"); }
  });

  it("deleting the user cascades the grants and tokens, and the old token gets 401", async () => {
    const c = await creator();
    const pair = await connect(c);
    const grant = await db.mcpGrant.findFirstOrThrow({ where: { userId: c.userId } });
    expect(await db.mcpToken.count({ where: { grantId: grant.id } })).toBe(2);
    await db.user.delete({ where: { id: c.userId } });
    userIds.splice(userIds.indexOf(c.userId), 1);
    expect(await db.mcpGrant.count({ where: { id: grant.id } })).toBe(0);
    expect(await db.mcpToken.count({ where: { grantId: grant.id } })).toBe(0);
    expect((await mcp(pair.access_token, "tools/list")).status).toBe(401);
    expect((await refresh(pair.refresh_token)).status).toBe(400);
  });
});
