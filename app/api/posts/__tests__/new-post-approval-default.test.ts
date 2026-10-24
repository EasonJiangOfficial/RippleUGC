/**
 * "REQUIRE APPROVAL BEFORE PUBLISHING" DEFAULTS **OFF**, OPT-IN.
 *
 * ⚠️ SPEC CHANGE, owner 2026-10-22: *"make require approval off by defualt
 * instead of on"*. This supersedes the earlier directive quoted below; the
 * default flipped from `true` to `false`, everything else here is unchanged.
 *
 * Earlier (superseded) owner directive: *"how many times do I have to tell you this? This should
 * be enabled by default on the Post Planner Slide-out. It should be enabled by
 * default and should be opt-out"*.
 *
 * ⛔ AND THE TRAP IT MUST NOT FALL INTO. `ScheduledPost.creatorRequireApproval`
 * is `Boolean?` with NO `@default`, deliberately, and the schema says so in six
 * places. Production at the time of writing:
 *
 *     NULL   6,144      false   355      true   43
 *
 * A column `@default(true)`, a backfill, or a read path that treats NULL as
 * `true` would arm approval on 6,144 live posts at once and stop them
 * publishing. THE DEFAULT LIVES AT THE POINT OF CREATION — every path that
 * MINTS a row writes `NEW_POST_REQUIRE_APPROVAL` explicitly, and NULL keeps meaning "never set" and
 * keeps behaving exactly as it does today.
 *
 * This file holds both halves: the new-row default, and the NULL invariant that
 * proves the 6,144 are untouched.
 *
 * The POST /api/posts harness is adapted from org-root-reject.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";
import { walkFiles } from "@/__tests__/helpers/walk-files";
import { join } from "node:path";

const store = vi.hoisted(() => ({ posts: [] as Array<Record<string, unknown>>, seq: 0 }));

const txStub = vi.hoisted(() => ({
  scheduledPost: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
      store.posts.find(post => post.id === where.id) ?? null,
    ),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const id = `id-${++store.seq}`;
      const rec = { id, ...data, targets: [], campaign: null, user: { name: "C", email: "c@x.com" } };
      store.posts.push(rec);
      return rec;
    }),
    update: vi.fn(async () => ({})),
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));

const snapMocks = vi.hoisted(() => ({
  isVaGridManaged: vi.fn(() => false),
  createManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => snapMocks);
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: vi.fn(async () => {}) }));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(async () => ({ allowed: true })),
  incrementPostUsage: vi.fn(async () => {}),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: vi.fn(() => "FREE"),
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
const queueAdd = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a) },
  enqueuePostReminder: vi.fn(async () => {}),
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(async () => ({ sent: [], skipped: [], failed: [] })),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(async () => {}),
}));

const dbState = vi.hoisted(() => ({
  campaign: null as Record<string, unknown> | null,
  // Settings -> "Require approval by default" (owner 2026-10-23).
  requireApprovalByDefault: false,
}));
const campaignFindFirst = vi.hoisted(() =>
  vi.fn(async ({ select }: { select?: Record<string, unknown> }) => {
    const c = dbState.campaign;
    if (!c) return null;
    if (!select) return c;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(select)) out[k] = k === "brand" ? (c.brand ?? null) : (c[k] ?? null);
    return out;
  }),
);

vi.mock("@/lib/prisma", () => {
  // The route commits the row, its debit and its batch claim in ONE
  // transaction, so the stub has to hand a client to the callback. Pass-through
  // (the same client), which is all this file needs: nothing here throws, so
  // there is no rollback to model — the rollback itself is pinned in
  // __tests__/api/posts-route-batch-idempotency.test.ts.
  const prismaStub: Record<string, unknown> = {
    $queryRaw: vi.fn(async () => []),
    // These native Instagram fixtures have no persisted Swello consent.
    postTarget: { findFirst: vi.fn(async () => null) },
    user: {
      findUnique: vi.fn(async () => ({
        id: "creator-1",
        plan: "FREE",
        requireApprovalByDefault: dbState.requireApprovalByDefault,
      })),
    },
    video: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) =>
        where.id === "vid-1" && where.userId === "creator-1"
          ? { id: "vid-1", userId: "creator-1", storagePath: "p" }
          : null,
      ),
    },
    connectedAccount: {
      // The accounts gate (lib/posts/require-linked-account-campaign.ts) runs
      // before every other create precondition and counts the caller's linked
      // accounts. One linked account, so the gate passes and this file keeps
      // testing the approval default rather than the gate.
      count: vi.fn(async () => 1),
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.includes("acc-1")
          ? [{ id: "acc-1", userId: "creator-1", platform: "INSTAGRAM", disconnectedAt: null }]
          : [],
      ),
    },
    campaign: { findFirst: campaignFindFirst },
    scheduledPost: txStub.scheduledPost,
  };
  prismaStub.$transaction = async (fn: (tx: unknown) => unknown) =>
    fn(prismaStub);
  return { prisma: prismaStub };
});

import { POST } from "@/app/api/posts/route";
import { postNeedsApproval } from "@/lib/approval/gate";
import { NEW_POST_REQUIRE_APPROVAL } from "@/lib/posts/new-post-defaults";

function req(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/posts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      videoId: "vid-1",
      description: "hi",
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      accountIds: ["acc-1"],
      campaignId: "camp-personal",
      ...body,
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.posts = [];
  store.seq = 0;
  dbState.requireApprovalByDefault = false;
  snapMocks.isVaGridManaged.mockReturnValue(false);
  dbState.campaign = {
    id: "camp-personal",
    userId: "creator-1",
    brandId: null, // no brand owns the gate → the creator's own flag decides
    name: "Solo Content",
    requireApproval: false,
    approvalMode: "NONE",
    brand: null,
  };
});

// ─── The default, at the point of creation ──────────────────────────────────

describe("POST /api/posts — a new post does NOT require approval by default", () => {
  it("writes creatorRequireApproval: false when the client sends nothing", async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(201);
    const data = txStub.scheduledPost.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.creatorRequireApproval).toBe(false);
  });

  it("schedules that post (SCHEDULED, not PENDING_APPROVAL)", async () => {
    // The operational consequence, asserted rather than assumed: with the
    // default off, a new post goes out on schedule unless the creator opts in.
    await POST(req({}));
    const data = txStub.scheduledPost.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.status).toBe("SCHEDULED");
  });

  it("IS OPT-IN — an explicit true is honoured and the post is held at PENDING_APPROVAL", async () => {
    const res = await POST(req({ creatorRequireApproval: true }));
    expect(res.status).toBe(201);
    const data = txStub.scheduledPost.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.creatorRequireApproval).toBe(true);
    expect(data.status).toBe("PENDING_APPROVAL");
  });

  it("never writes NULL for a new row", async () => {
    await POST(req({}));
    const data = txStub.scheduledPost.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.creatorRequireApproval).not.toBeNull();
    expect("creatorRequireApproval" in data).toBe(true);
  });
});

// ─── The creator's own Settings default (owner 2026-10-23) ──────────────────

describe("POST /api/posts — the creator's \"Require approval by default\" seeds a new post", () => {
  it("an absent value takes the Settings default ON: written true and held", async () => {
    dbState.requireApprovalByDefault = true;
    const res = await POST(req({}));
    expect(res.status).toBe(201);
    const data = txStub.scheduledPost.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.creatorRequireApproval).toBe(true);
    expect(data.status).toBe("PENDING_APPROVAL");
  });

  it("the composer's explicit false still wins over a default that is ON", async () => {
    dbState.requireApprovalByDefault = true;
    await POST(req({ creatorRequireApproval: false }));
    const data = txStub.scheduledPost.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.creatorRequireApproval).toBe(false);
    expect(data.status).toBe("SCHEDULED");
  });
});

// ─── The trap: existing NULL rows must be completely unaffected ─────────────

describe("existing NULL rows keep behaving exactly as they do today", () => {
  const openCampaign = { id: "c", brandId: null, requireApproval: false, approvalMode: "NONE", brand: null };

  it("postNeedsApproval still requires an explicit === true", () => {
    // These three are the 6,144 NULL + 355 false rows. None of them may hold.
    expect(postNeedsApproval(openCampaign, { creatorRequireApproval: null })).toBe(false);
    expect(postNeedsApproval(openCampaign, { creatorRequireApproval: undefined })).toBe(false);
    expect(postNeedsApproval(openCampaign, { creatorRequireApproval: false })).toBe(false);
    expect(postNeedsApproval(openCampaign, {})).toBe(false);
    expect(postNeedsApproval(openCampaign, null)).toBe(false);
    // ...and the 43 true rows still do.
    expect(postNeedsApproval(openCampaign, { creatorRequireApproval: true })).toBe(true);
  });

  it("the column still has NO @default in the schema", () => {
    const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
    expect(schema).toMatch(/^\s*creatorRequireApproval Boolean\?\s*$/m);
    expect(schema).not.toMatch(/creatorRequireApproval\s+Boolean\?\s*@default/);
  });

  it("no migration backfills the column", () => {
    // A backfill is the other way the 6,144 could be armed.
    const files = walkFiles("prisma/migrations").filter(file => readFileSync(file, "utf8").includes("creatorRequireApproval"));
    for (const f of files) {
      const raw = readFileSync(join(process.cwd(), f), "utf8");
      // ⚠️ STATEMENTS ONLY — `--` COMMENT LINES ARE STRIPPED FIRST.
      // The column is now cited by NAME in the prose of four LATER migrations,
      // as the worked example of why a nullable column takes no default. Two of
      // them say the word "default" within 80 characters of the citation
      // ("a boolean-with-default only encodes two", "re-defaulted"), so
      // matching the raw file flagged a migration that alters a DIFFERENT
      // table and touches nothing. Stripping the comments narrows this to
      // executable SQL, which is the only thing that can arm the 6,144 rows.
      const sql = raw
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n");
      expect(sql).not.toMatch(/UPDATE[\s\S]*creatorRequireApproval/i);
      expect(sql).not.toMatch(/creatorRequireApproval[\s\S]{0,80}(SET )?DEFAULT/i);
    }
  });
});

// ─── Every OTHER creation path carries the same default ─────────────────────

describe("the default applies on EVERY creation path, not one of five", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  it("the constant is the single authority and is false", () => {
    expect(NEW_POST_REQUIRE_APPROVAL).toBe(false);
  });

  it.each([
    ["POST /api/posts/draft (planner add-row + placeholder)", "app/api/posts/draft/route.ts"],
    ["POST /api/posts/batch-plan (batch composer + agent propose-confirm)", "app/api/posts/batch-plan/route.ts"],
    ["the daily planner fill", "lib/posts/ensure-daily-rows.ts"],
    ["POST /api/posts (composer single + slide-out save)", "app/api/posts/route.ts"],
  ])("%s writes the shared default", (_label, path) => {
    const src = read(path);
    // Owner 2026-10-23: through the creator's Settings default — the shared
    // resolver (`newPostRequireApproval`) or its server loader, both of which
    // fall back to NEW_POST_REQUIRE_APPROVAL.
    expect(src).toMatch(/from "@\/lib\/posts\/(new-post-defaults|load-new-post-approval-default)"/);
    expect(src).toMatch(/newPostRequireApproval\(|loadNewPostRequireApproval\(/);
    // Nobody restates the literal — that is how the paths drift apart.
    expect(src).not.toMatch(/creatorRequireApproval: (true|false),/);
  });
});
