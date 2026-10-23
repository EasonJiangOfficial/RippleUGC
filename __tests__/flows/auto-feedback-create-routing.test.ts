/**
 * Integration flow: POST /api/posts create-time routing (R2, E1/E2/E3/E28).
 *
 * Covers INT-1 (brand-managed approval campaign ⇒ post + every target held at
 * PENDING_APPROVAL), INT-2 (held ⇒ NO publish job enqueued; not-held ⇒
 * enqueued), and EDGE-1/EDGE-2 (own campaign / community ⇒ SCHEDULED, never
 * held). Drives the REAL route so the gate wiring (campaign select includes
 * brand.orgType) is exercised end-to-end.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({
  videos: new Map<string, any>(),
  accounts: new Map<string, any>(),
  campaigns: new Map<string, any>(),
  posts: [] as any[],
  seq: 0,
}));
const queueAdd = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const notifySpy = vi.hoisted(() =>
  vi.fn(async (..._a: any[]) => ({ sent: [], skipped: [], failed: [] })),
);

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/plan", () => ({
  canCreatePost: async () => ({ allowed: true }),
  incrementPostUsage: async () => {},
  // POST /api/posts selects the creator's effective-plan fields (route:160-163)
  // and passes the row to isVaGridManaged + shouldScheduleWarmupAtCreation,
  // which call the REAL effectivePlan (lib/ultra/snap-schedule.ts:64,
  // lib/posts/warmup-gate.ts:31). These flows use a plain non-ULTRA creator, so
  // resolve to the stored plan (defaulting FREE) — never ULTRA — so the row is
  // "not managed" and the bot-warmup gate is "allowed".
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: (user: { plan?: string } | null | undefined) =>
    user?.plan ?? "FREE",
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a) },
  enqueuePostReminder: vi.fn(async () => {}),
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: (...a: unknown[]) => notifySpy(...a),
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;
  // Interpret the consent WHERE, including its Instagram non-null branch.
  // Comparing two missing swelloUseAccountDefaults properties used to turn
  // every native target into a false-positive consent match after OR landed.
  const targetMatches = (target: any, where: any): boolean =>
    Object.entries(where).every(([key, value]: [string, any]) =>
      key === "OR" ? value.some((clause: any) => targetMatches(target, clause))
        : value && typeof value === "object" && "not" in value
          ? (target[key] ?? null) !== value.not
          : (target[key] ?? null) === value,
    );
  const prismaStub: Record<string, unknown> = {
      $queryRaw: vi.fn(async () => []),
      postTarget: {
        findFirst: vi.fn(async ({ where }: any) =>
          store.posts.find((post) => post.id === where.scheduledPostId)?.targets
            ?.find((target: any) => targetMatches(target, Object.fromEntries(Object.entries(where).filter(([key]) => key !== "scheduledPostId")))) ?? null,
        ),
      },
      // POST /api/posts:160 selects the creator's effective-plan fields via
      // prisma.user.findUnique. A real creator row is returned (non-ULTRA, no
      // active trial) so the managed-grid + warmup gates resolve to plain.
      user: {
        findUnique: vi.fn(async () => ({
          plan: "FREE",
          trialEndsAt: null,
          stripeSubscriptionId: null,
          trialDecisionMade: true,
        })),
      },
      video: {
        findFirst: vi.fn(async ({ where }: any) => {
          const v = store.videos.get(where.id);
          return v && v.userId === where.userId ? v : null;
        }),
      },
      connectedAccount: {
        findMany: vi.fn(async ({ where }: any) =>
          [...store.accounts.values()].filter(
            (a) =>
              where.id.in.includes(a.id) &&
              a.userId === where.userId &&
              a.disconnectedAt === null,
          ),
        ),
        // `count` backs the accounts-gate
        // (lib/posts/require-linked-account-campaign.ts) — satisfied by
        // default so this suite (approval routing) is unaffected.
        count: vi.fn(async () => 1),
      },
      campaign: {
        findFirst: vi.fn(async ({ where, select }: any) => {
          const c = store.campaigns.get(where.id);
          if (!c || c.userId !== where.userId) return null;
          if (!select) return c;
          const out: any = {};
          for (const k of Object.keys(select)) {
            if (k === "brand" && select.brand) {
              out.brand = c.brand ?? null;
            } else if (select[k]) {
              out[k] = c[k] ?? null;
            }
          }
          return out;
        }),
      },
      scheduledPost: {
        findUnique: vi.fn(async ({ where }: any) =>
          store.posts.find((post) => post.id === where.id) ?? null,
        ),
        updateMany: vi.fn(async ({ where, data }: any) => {
          const matches = store.posts.filter((post) =>
            Object.entries(where).every(([key, value]) => key === "targets"
              ? !post.targets.some((target: any) => targetMatches(target, (value as any).none))
              : post[key] === value),
          );
          for (const post of matches) Object.assign(post, data);
          return { count: matches.length };
        }),
        create: vi.fn(async ({ data, include }: any) => {
          const id = genId();
          const targets = (data.targets?.create ?? []).map((t: any, i: number) => ({
            id: `${id}-t${i}`,
            swelloUseAccountDefaults: null,
            igFacebookCrosspost: null,
            tiktokSoundUrl: null,
            ...t,
          }));
          const campaign = data.campaignId
            ? store.campaigns.get(data.campaignId)
            : null;
          const rec = {
            // Nullable Prisma fields are present on a real freshly created row.
            publishTransport: null,
            id,
            ...data,
            targets,
            campaign,
            user: { name: "C", email: "c@x.com" },
          };
          store.posts.push(rec);
          void include;
          return rec;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const p = store.posts.find((x) => x.id === where.id);
          if (p) Object.assign(p, data);
          return p;
        }),
      },
  };
  /**
   * The credit debit joins the insert's transaction (lib/scheduling/hooks.ts),
   * so the non-managed create path now opens one. The callback runs inline
   * against this same store-backed stub.
   */
  prismaStub.$transaction = async (fn: (tx: unknown) => unknown) => fn(prismaStub);
  return { prisma: prismaStub };
});

const route = await import("@/app/api/posts/route");

function req(campaignId: string, extra: Record<string, unknown> = {}) {
  return new NextRequest("https://t/api/posts", {
    method: "POST",
    body: JSON.stringify({
      videoId: "vid-1",
      description: "hello",
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      accountIds: ["acc-1"],
      campaignId,
      ...extra,
    }),
  });
}

beforeEach(() => {
  store.videos.clear();
  store.accounts.clear();
  store.campaigns.clear();
  store.posts.length = 0;
  store.seq = 0;
  queueAdd.mockClear();
  notifySpy.mockClear();
  store.videos.set("vid-1", { id: "vid-1", userId: "creator-1", storagePath: "p" });
  store.accounts.set("acc-1", {
    id: "acc-1",
    userId: "creator-1",
    platform: "INSTAGRAM",
    disconnectedAt: null,
    campaign: { brandId: null, brand: null },
  });
});

describe("create routing — INT-1 brand-managed approval campaign holds the post", () => {
  it("post + every target at PENDING_APPROVAL; NO publish job; notify fired (DISCORD)", async () => {
    store.campaigns.set("camp-brand", {
      id: "camp-brand",
      userId: "creator-1",
      name: "Brand Camp",
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
      requireApproval: true,
      approvalMode: "DISCORD",
    });

    const res = await route.POST(req("camp-brand"));
    expect(res.status).toBe(201);

    const post = store.posts[0];
    expect(post.status).toBe("PENDING_APPROVAL");
    expect(post.targets.every((t: any) => t.status === "PENDING_APPROVAL")).toBe(true);
    // INT-2: held ⇒ no publish job enqueued.
    expect(queueAdd).not.toHaveBeenCalled();
    // DISCORD mode ⇒ notify fired.
    expect(notifySpy).toHaveBeenCalledTimes(1);
  });

  it("ON_SITE mode holds the post but does NOT call the bot notify", async () => {
    store.campaigns.set("camp-onsite", {
      id: "camp-onsite",
      userId: "creator-1",
      name: "Onsite",
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
      requireApproval: true,
      approvalMode: "ON_SITE",
    });

    const res = await route.POST(req("camp-onsite"));
    expect(res.status).toBe(201);
    expect(store.posts[0].status).toBe("PENDING_APPROVAL");
    expect(queueAdd).not.toHaveBeenCalled();
    expect(notifySpy).not.toHaveBeenCalled();
  });
});

describe("create routing — INT-2 not held ⇒ SCHEDULED + enqueued", () => {
  it("brand campaign with requireApproval OFF publishes normally", async () => {
    store.campaigns.set("camp-off", {
      id: "camp-off",
      userId: "creator-1",
      name: "Off",
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
      requireApproval: false,
      approvalMode: "NONE",
    });

    const res = await route.POST(req("camp-off"));
    expect(res.status).toBe(201);
    expect(store.posts[0].status).toBe("SCHEDULED");
    expect(queueAdd).toHaveBeenCalledTimes(1);
    expect(notifySpy).not.toHaveBeenCalled();
  });
});

describe("create routing — EDGE-1/2 own + community never held", () => {
  it("EDGE-1: own campaign (brandId null) ⇒ SCHEDULED + enqueued even with stale approval flags", async () => {
    store.campaigns.set("camp-own", {
      id: "camp-own",
      userId: "creator-1",
      name: "Own",
      brandId: null,
      brand: null,
      // stale flags that must be ignored:
      requireApproval: true,
      approvalMode: "DISCORD",
    });

    // ⚠️ `creatorRequireApproval: false` IS THE POINT OF THIS CALL, not a
    // weakening of the assertion. This case is about STALE CAMPAIGN FLAGS
    // (`requireApproval` / `approvalMode` left behind by a brand un-link) never
    // holding a `brandId: null` campaign's post — a CAMPAIGN-state axis.
    //
    // An absent `creatorRequireApproval` takes NEW_POST_REQUIRE_APPROVAL
    // (lib/posts/new-post-defaults.ts; OFF since owner 2026-10-22, ON before).
    // Leaning on that default would make this test pass or fail for a reason
    // that has nothing to do with stale campaign flags. Opting the creator out
    // explicitly isolates the axis under test: with the creator branch
    // disarmed, ONLY the stale flags could hold this post — and they must not.
    //
    // The new default has its own coverage in
    // app/api/posts/__tests__/new-post-approval-default.test.ts.
    const res = await route.POST(req("camp-own", { creatorRequireApproval: false }));
    expect(res.status).toBe(201);
    expect(store.posts[0].status).toBe("SCHEDULED");
    expect(queueAdd).toHaveBeenCalledTimes(1);
    expect(notifySpy).not.toHaveBeenCalled();
  });

  // ⚠️ SPEC CHANGE (owner 2026-10-22, "make require approval off by defualt
  // instead of on"): the hold is now opt-IN, so EDGE-1b sends `true` explicitly
  // and EDGE-1c pins that saying nothing no longer holds.
  it("EDGE-1b: the same own campaign HOLDS when the creator opts in", async () => {
    // The other half of the axis, so the pair pins both directions: stale
    // campaign flags are inert, the creator's own default is not.
    store.campaigns.set("camp-own-2", {
      id: "camp-own-2",
      userId: "creator-1",
      name: "Own",
      brandId: null,
      brand: null,
      requireApproval: false,
      approvalMode: "NONE",
    });

    const res = await route.POST(req("camp-own-2", { creatorRequireApproval: true }));
    expect(res.status).toBe(201);
    expect(store.posts[0].status).toBe("PENDING_APPROVAL");
    expect(store.posts[0].creatorRequireApproval).toBe(true);
  });

  it("EDGE-1c: the same own campaign is NOT held when the creator says nothing", async () => {
    store.campaigns.set("camp-own-3", {
      id: "camp-own-3",
      userId: "creator-1",
      name: "Own",
      brandId: null,
      brand: null,
      requireApproval: false,
      approvalMode: "NONE",
    });

    const res = await route.POST(req("camp-own-3"));
    expect(res.status).toBe(201);
    expect(store.posts[0].status).toBe("SCHEDULED");
    expect(store.posts[0].creatorRequireApproval).toBe(false);
  });

  it("EDGE-2: community org ⇒ SCHEDULED, never held", async () => {
    store.campaigns.set("camp-comm", {
      id: "camp-comm",
      userId: "creator-1",
      name: "Community",
      brandId: "brand-1",
      brand: { orgType: "COMMUNITY" },
      requireApproval: true,
      approvalMode: "DISCORD",
    });

    const res = await route.POST(req("camp-comm"));
    expect(res.status).toBe(201);
    expect(store.posts[0].status).toBe("SCHEDULED");
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });
});
