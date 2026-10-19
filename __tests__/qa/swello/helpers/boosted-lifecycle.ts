/**
 * Shared fixtures for the boosted lifecycle QA-database suite
 * (__tests__/qa/swello/boosted-lifecycle*.db.test.ts, spec
 * docs/specs/2026-10-16-boosted-swello-overhaul.md §6).
 *
 * Real PostgreSQL, real route handlers, real worker sweeps. Only Swello's HTTP
 * is simulated here, per the owner's docs (spec §3): POST/PATCH/DELETE
 * /v1/schedule, GET /v1/posts, GET /v1/creators, GET /v1/capabilities, with
 * scriptable 400/409/423/429/503 answers. Every request is recorded so a test
 * can assert the exact calls (and that no second POST ever reached Swello).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { prisma as db } from "@/lib/prisma";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { priceCredits } from "@/lib/credits/rates";
import { HELD_BOOSTED_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";

export const M = 60_000;
export const H = 60 * M;

/** Refuse to run anywhere but a disposable local QA database. */
export function assertQaDatabase() {
  const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
  if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.pathname.startsWith("/ripplev2_qa")) {
    throw Error("The boosted lifecycle suite requires a disposable local QA database");
  }
}

const etHour = (ms: number) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date(ms)));

/** The first whole 5-minute instant at least `minLeadMs` after `from` that sits
 * well inside Swello's posting window (10:00-22:59 ET), so every boosted rule
 * other than the one a test exercises is satisfied. */
export function boostedSlot(minLeadMs: number, from = Date.now()): Date {
  const step = 5 * M;
  let t = Math.ceil((from + minLeadMs) / step) * step;
  for (let i = 0; i < 2000 && (etHour(t) < 10 || etHour(t) > 22); i++) t += step;
  return new Date(t);
}

const etClock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23" });
/** The next whole minute at or after `from` whose ET wall clock reads
 * `hour`:`minute`. A test that offsets several slots from one slot pins its
 * clock with this, so the posting window cannot fold two of them onto the
 * next morning's 10:00 (they did after about 17:00 ET). */
export function nextEtTime(hour: number, minute = 0, from = Date.now()): number {
  let t = Math.ceil(from / M) * M;
  for (let i = 0; i < 49 * 60; i++, t += M) {
    const [h, m] = etClock.formatToParts(new Date(t)).filter(part => part.type === "hour" || part.type === "minute").map(part => Number(part.value));
    if (h === hour && m === minute) return t;
  }
  throw Error(`no ${hour}:${minute} ET within two days`);
}

/** A held Boosted post's slot. The save door refuses a held time under
 * HELD_BOOSTED_MIN_LEAD_MS (4h10m, #1802), so a bare `boostedSlot(4 * H)`
 * failed whenever now + 4h landed inside the window (about 06:00-18:00 ET).
 * One minute more covers the door's own later clock read. */
export function heldSlot(from = Date.now()): Date {
  return boostedSlot(HELD_BOOSTED_MIN_LEAD_MS + M, from);
}

/** One Boosted platform unit (PREMIUM_POST), the price of a plain target. */
export const UNIT = priceCredits("PREMIUM_POST", 1, 3);

// ─── The Swello simulator ────────────────────────────────────────────────

export type SimCall = { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> | null };
export type SimPost = {
  object: "post"; id: string; platform: string; account: string; account_id: number; content_id: number;
  status: string; scheduled_for: string; requested_for: string; caption: string; url: string | null;
  posted_at: string | null; stats: null; failure_reason: string | null;
};
type Script = { method: string; path?: RegExp; respond: (call: SimCall, sim: SwelloSim) => Response | Promise<Response> };

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });

/** Swello's documented error envelope `{ error: { code, message } }`. */
export const swelloError = (status: number, code: string, headers: Record<string, string> = {}) =>
  json({ error: { code, message: `synthetic ${code}` } }, status, headers);

/** A 409 needs_confirmation: nothing written, the request must be resent with force. */
export const needsConfirmation = (...codes: string[]) =>
  json({ error: { code: "needs_confirmation", message: "synthetic warnings" }, warnings: codes.map(code => ({ code, message: `synthetic ${code}` })) }, 409);

export class SwelloSim {
  calls: SimCall[] = [];
  posts: SimPost[] = [];
  /** Rows of other Swello customers/posts the feed also returns. */
  foreign: SimPost[] = [];
  accounts = new Map<number, { platform: string; username: string }>();
  /** Minutes Swello moves each platform's requested time (docs: up to +/-60). */
  jitter: Record<string, number> = { instagram: -30, tiktok: -15, youtube: 0 };
  unexpected: SimCall[] = [];
  private scripts: Script[] = [];
  private nextContent = 100_000 + Math.floor(Math.random() * 1_000_000_000);

  /** Answer the next matching request with `respond` (FIFO, one use each). */
  once(method: string, respond: Script["respond"], path?: RegExp) {
    this.scripts.push({ method, path, respond });
    return this;
  }

  of(method: string, path: string | RegExp) {
    return this.calls.filter(call => call.method === method && (typeof path === "string" ? call.path === path : path.test(call.path)));
  }
  get scheduleCalls() { return this.of("POST", "/v1/schedule"); }
  get patchCalls() { return this.of("PATCH", /^\/v1\/schedule\/\d+$/); }
  get deleteCalls() { return this.of("DELETE", /^\/v1\/schedule\/\d+$/); }
  get feedCalls() { return this.of("GET", "/v1/posts"); }
  /** Every call that can change Swello (POST/PATCH/DELETE). */
  get writes() { return this.calls.filter(call => call.method !== "GET"); }
  postsFor(remote: number) { return this.scheduleCalls.filter(call => (call.body?.accounts as number[] | undefined)?.[0] === remote); }
  /** What Swello still holds for one account (queued/assigned/in progress). */
  liveFor(remote: number) { return this.posts.filter(post => post.account_id === remote && ["scheduled", "queued", "assigned", "in progress"].includes(post.status)); }

  /** Swello writes a post exactly as the default POST would, without a call:
   * a request whose response was lost after Swello committed it. */
  commit(body: Record<string, unknown>) {
    const remote = (body.accounts as number[])[0];
    const account = this.accounts.get(remote);
    if (!account) throw Error(`sim: unknown account ${remote}`);
    const contentId = this.nextContent++;
    const scheduledFor = new Date(Date.parse(String(body.scheduled_for)) + (this.jitter[account.platform] ?? 0) * M).toISOString();
    const post: SimPost = { object: "post", id: `${account.platform}_${contentId}`, platform: account.platform, account: account.username, account_id: remote, content_id: contentId, status: "queued", scheduled_for: scheduledFor, requested_for: String(body.scheduled_for), caption: String(body.caption), url: null, posted_at: null, stats: null, failure_reason: null };
    this.posts.push(post);
    return post;
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const href = String(input instanceof Request ? input.url : input);
    const url = new URL(href);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: Record<string, unknown> | null = null;
    try { body = init?.body ? JSON.parse(String(init.body)) : null; } catch { body = null; }
    const call: SimCall = { method, path: url.pathname, query: url.searchParams, body };
    if (url.origin !== "https://api.swello.ai") { this.unexpected.push(call); return json({ error: { code: "unexpected_host", message: href } }, 500); }
    this.calls.push(call);
    const index = this.scripts.findIndex(script => script.method === method && (!script.path || script.path.test(url.pathname)));
    if (index >= 0) {
      const [script] = this.scripts.splice(index, 1);
      return script.respond(call, this);
    }
    return this.defaultAnswer(call);
  };

  /** What Swello answers when no script matches (a script may finish with it). */
  defaultAnswer(call: SimCall): Response {
    const { method, path } = call;
    if (method === "GET" && path === "/v1/capabilities") {
      return json({ data: { limits: { spacing_warning_hours: 6, min_lead_hours: 2, max_days_out: 120, posting_window_et: { open: "08:00", close: "02:00" }, timezone: "America/New_York" } } });
    }
    if (method === "GET" && path === "/v1/creators") {
      return json({ data: { creators: [{ id: 1, name: "fixture", status: "active", accounts: [...this.accounts].map(([id, a]) => ({ id, username: a.username, platform: a.platform, schedulable: true, unschedulable_reason: null, facebook_linked: false })) }], unassigned_accounts: [] } });
    }
    if (method === "GET" && path === "/v1/posts") {
      const status = call.query.get("status") ?? "all";
      const live = ["scheduled", "queued", "assigned", "in progress"];
      const rows = [...this.foreign, ...this.posts].filter(post => status === "all" || (status === "scheduled" ? live.includes(post.status) : post.status === status));
      return json({ data: { object: "list", total: rows.length, has_more: false, next_cursor: null, metrics_as_of: null, posts: rows } });
    }
    if (method === "POST" && path === "/v1/schedule") {
      const remote = (call.body?.accounts as number[] | undefined)?.[0];
      if (remote === undefined || !this.accounts.has(remote)) return swelloError(400, "unknown_account");
      const post = this.commit(call.body!);
      return json({ data: { object: "schedule", content_id: post.content_id, video: { url: String(call.body!.video_url), bytes: 1000, source_url: null }, warnings: [],
        posts: [{ id: post.id, platform: post.platform, account: post.account, account_id: remote, status: "queued", scheduled_for: post.scheduled_for, requested_for: post.requested_for, jitter_minutes: this.jitter[post.platform] ?? 0, post_date: post.scheduled_for.slice(0, 10) }] } });
    }
    const contentPath = path.match(/^\/v1\/schedule\/(\d+)$/);
    if (contentPath && (method === "PATCH" || method === "DELETE")) {
      const contentId = Number(contentPath[1]);
      const rows = this.posts.filter(post => post.content_id === contentId);
      if (!rows.length) return swelloError(404, "not_found");
      if (method === "PATCH") {
        for (const post of rows) {
          if (typeof call.body?.scheduled_for === "string") {
            post.requested_for = call.body.scheduled_for;
            post.scheduled_for = new Date(Date.parse(call.body.scheduled_for) + (this.jitter[post.platform] ?? 0) * M).toISOString();
          }
          if (typeof call.body?.caption === "string") post.caption = call.body.caption;
        }
        return json({ data: { object: "schedule", content_id: contentId, posts: rows.map(post => ({ id: post.id, platform: post.platform, status: post.status, scheduled_for: post.scheduled_for, requested_for: post.requested_for })), warnings: [] } });
      }
      const changed = rows.filter(post => ["scheduled", "queued", "assigned"].includes(post.status));
      for (const post of changed) post.status = "cancelled";
      const unchanged = rows.filter(post => !changed.includes(post));
      return json({ data: { object: "cancellation", content_id: contentId, changed: changed.map(post => ({ id: post.id, platform: post.platform, status: "cancelled" })), unchanged: unchanged.map(post => ({ id: post.id, platform: post.platform, status: post.status, reason: "already_published" })), warnings: [] } });
    }
    this.unexpected.push(call);
    return json({ error: { code: "unexpected", message: `${method} ${path}` } }, 500);
  }
}

/** A row of some other post in the same feed (foreign to every candidate). */
export function foreignRow(platform = "instagram"): SimPost {
  const contentId = 900_000_000 + Math.floor(Math.random() * 1_000_000);
  return { object: "post", id: `${platform}_foreign_${contentId}`, platform, account: "someone_else", account_id: 1_999_000_000 + Math.floor(Math.random() * 1_000), content_id: contentId, status: "posted", scheduled_for: new Date().toISOString(), requested_for: new Date().toISOString(), caption: "not ours", url: null, posted_at: new Date(Date.now() - H).toISOString(), stats: null, failure_reason: null };
}

// ─── Seeds ───────────────────────────────────────────────────────────────

export const PLATFORMS = ["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const;
export type Platform = (typeof PLATFORMS)[number];

export type World = {
  prefix: string; uid: string; editor: string; admin: string; brand: string | null; cid: string;
  accounts: Record<Platform, { id: string; remote: number }>;
};

/** A paying (MAX) creator with a BOOSTED deal: three Swello-mapped partner
 * accounts and a fresh credit grant. `brand` adds a brand gate (ON_SITE). */
export async function seedWorld(sim: SwelloSim, options: { brand?: boolean; credits?: boolean } = {}): Promise<World> {
  const prefix = `qa-boosted-life-${randomUUID()}`;
  const uid = `${prefix}-creator`, editor = `${prefix}-editor`, admin = `${prefix}-admin`, cid = `${prefix}-campaign`;
  const brand = options.brand ? `${prefix}-brand` : null;
  await db.user.createMany({ data: [
    { id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "MAX", stripeSubscriptionId: "synthetic", trialDecisionMade: true },
    { id: editor, email: `${editor}@example.invalid`, role: "CREATOR" },
    { id: admin, email: `${admin}@example.invalid`, role: "BRAND", adminRole: "ADMIN" },
    ...(brand ? [{ id: brand, email: `${brand}@example.invalid`, role: "BRAND" as const, orgType: "BRAND" as const, name: "Synthetic Brand" }] : []),
  ] });
  await db.campaign.create({ data: { id: cid, userId: uid, name: "Boosted lifecycle deal", fulfilment: "BOOSTED", ...(brand ? { brandId: brand, requireApproval: true, approvalMode: "ON_SITE" } : {}) } });
  const base = 1_600_000_000 + Math.floor(Math.random() * 300_000_000);
  const creatorMap = await db.swelloCreatorMapping.create({ data: { creatorUserId: uid, campaignId: cid, remoteCreatorId: base - 7, verifiedByUserId: admin } });
  const accounts = {} as World["accounts"];
  for (const [i, platform] of PLATFORMS.entries()) {
    const remote = base + i;
    const id = `${prefix}-${platform.toLowerCase()}`;
    accounts[platform] = { id, remote };
    await db.connectedAccount.create({ data: { id, userId: uid, campaignId: cid, platform, platformUserId: `partner:swello:${remote}`, providerAccountId: String(remote), provider: "PARTNER", username: `fixture_${platform.toLowerCase()}`, accessToken: "" } });
    await db.swelloAccountMapping.create({ data: { creatorMappingId: creatorMap.id, connectedAccountId: id, remoteAccountId: remote, platform, schedulable: true, observedAt: new Date() } });
    sim.accounts.set(remote, { platform: platform.toLowerCase(), username: `fixture_${platform.toLowerCase()}` });
  }
  if (options.credits !== false) await grantCycleCredits({ userId: uid, plan: "MAX", cycleKey: prefix });
  return { prefix, uid, editor, admin, brand, cid, accounts };
}

export type PostSeed = {
  status: "PENDING_APPROVAL" | "SCHEDULED" | "FAILED";
  publishTransport: "SWELLO_PENDING" | null;
  scheduledAt: Date;
  creatorRequireApproval?: boolean | null;
  /** The editor's accepted cut (a Video the EDITOR owns), as 'No more hunting'. */
  editorCut?: boolean;
  description?: string;
  review?: boolean;
};

/** A Boosted post with no Swello journal yet, in one of production's measured
 * shapes (spec §5). Targets follow the post status; TikTok and YouTube use the
 * Swello account defaults, Instagram follows the deal. */
export async function seedPost(world: World, seed: PostSeed): Promise<{ pid: string; vid: string; token: string | null }> {
  const pid = `${world.prefix}-post-${randomUUID().slice(0, 8)}`;
  const vid = `${pid}-video`;
  const owner = seed.editorCut ? world.editor : world.uid;
  await db.video.create({ data: { id: vid, userId: owner, filename: "cut.mp4", storagePath: `${world.prefix}/${vid}.mp4`, sizeBytes: BigInt(1000), mimeType: "video/mp4" } });
  const token = seed.review ? randomBytes(16).toString("hex") : null;
  await db.scheduledPost.create({ data: {
    id: pid, userId: world.uid, campaignId: world.cid, videoId: vid, description: seed.description ?? "Boosted lifecycle fixture", scheduledAt: seed.scheduledAt,
    status: seed.status, publishTransport: seed.publishTransport, premiumRail: true, creatorRequireApproval: seed.creatorRequireApproval ?? true,
    ...(seed.editorCut ? { editedVideoId: vid, creativePhase: "FEEDBACK", editorState: "DONE", editorDeliveredAt: new Date(Date.now() - 24 * H), editedByUserId: world.editor } : {}),
    ...(token ? { reviewPublicId: token, reviewLinkExpiresAt: new Date(Date.now() + 7 * 24 * H) } : {}),
  } });
  await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: world.accounts.INSTAGRAM.id, status: seed.status } });
  await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: world.accounts.TIKTOK.id, status: seed.status, swelloUseAccountDefaults: true } });
  await db.postTarget.create({ data: { scheduledPostId: pid, connectedAccountId: world.accounts.YOUTUBE.id, status: seed.status, swelloUseAccountDefaults: true, youtubeMadeForKids: false } });
  return { pid, vid, token };
}

/** Everything this world wrote, except the append-only credit ledger (and the
 * users it references), which stays in the disposable lane. */
export async function cleanupWorld(world: World | null) {
  if (!world) return;
  const posts = await db.scheduledPost.findMany({ where: { userId: world.uid }, select: { id: true } });
  const ids = posts.map(post => post.id);
  const accountIds = Object.values(world.accounts).map(a => a.id);
  await db.swelloOperation.deleteMany({ where: { scheduledPostId: { in: ids } } });
  await db.postLog.deleteMany({ where: { scheduledPostId: { in: ids } } });
  await db.approvalRecord.deleteMany({ where: { scheduledPostId: { in: ids } } });
  await db.platformPost.deleteMany({ where: { connectedAccountId: { in: accountIds } } });
  await db.scheduledPost.deleteMany({ where: { id: { in: ids } } });
  await db.notification.deleteMany({ where: { userId: { in: [world.uid, world.editor, world.admin, ...(world.brand ? [world.brand] : [])] } } });
  await db.swelloAccountMapping.deleteMany({ where: { connectedAccountId: { in: accountIds } } });
  await db.swelloCreatorMapping.deleteMany({ where: { creatorUserId: world.uid } });
  await db.video.deleteMany({ where: { userId: { in: [world.uid, world.editor] } } });
  await db.connectedAccount.deleteMany({ where: { userId: world.uid } });
  await db.campaign.deleteMany({ where: { id: world.cid } });
}

// ─── Readers ─────────────────────────────────────────────────────────────

export const row = (pid: string) => db.scheduledPost.findUniqueOrThrow({
  where: { id: pid },
  include: { targets: { select: { id: true, status: true, connectedAccountId: true, publishedAt: true, providerPostId: true } }, swelloOperations: { orderBy: { id: "asc" } } },
});
export const schedules = <T extends { action: string }>(ops: T[]) => ops.filter(op => op.action === "SCHEDULE");
export const targetStatuses = (post: { targets: Array<{ status: string }> }) => [...new Set(post.targets.map(t => t.status))];

/** This post's credits: what was debited and what came back, from the ledger. */
export async function money(world: World, pid: string) {
  const rows = await db.creditLedgerEntry.findMany({ where: { userId: world.uid, refType: "SCHEDULED_POST", refId: pid } });
  const sum = (type: string) => rows.filter(r => r.type === type).reduce((total, r) => total + Math.abs(r.amountCredits.toNumber()), 0);
  const round = (n: number) => Math.round(n * 100) / 100;
  return { charged: round(sum("DEBIT")), refunded: round(sum("REFUND")) };
}

export const notices = (userId: string) => db.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { type: true, title: true, body: true, dedupeKey: true } });
export const logs = (pid: string) => db.postLog.findMany({ where: { scheduledPostId: pid }, orderBy: { createdAt: "asc" }, select: { level: true, message: true } });

/** A creator-facing sentence must never carry a raw machine code. */
export const RAW_CODE = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;

// ─── Requests ────────────────────────────────────────────────────────────

export const request = (path: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, headers: { "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
export const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
