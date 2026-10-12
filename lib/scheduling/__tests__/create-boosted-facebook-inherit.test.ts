/**
 * createScheduledPostRow with NO per-post Instagram settings on a boosted deal:
 * the REAL inherit choke point and the REAL Swello transport selection run on a
 * stateful fake tx. Deal ON + Facebook linked writes true; deal ON + unlinked
 * writes false. Either way the post lands SWELLO_PENDING and nothing throws —
 * the explicit-intent backstop in create.ts never fires, because selection
 * succeeds first. A post whose selection FAILS (not SCHEDULED, or a job already
 * set) must not throw either: the inherited default is not caller consent. Only
 * a value the caller wrote before inherit makes a failed selection throw.
 */
import { beforeEach, expect, it, vi } from "vitest";
const hooks = vi.hoisted(() => ({ check: vi.fn(), charge: vi.fn() }));
vi.mock("../hooks", () => ({ assertSchedulingAllowed: hooks.check, recordScheduledPostsCreated: hooks.charge }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { createScheduledPostRow } from "../create";

type Target = { id: string; scheduledPostId: string; connectedAccountId: string; swelloUseAccountDefaults: boolean; igFacebookCrosspost: boolean | null };
function fakeTx(facebookLinked: boolean | null, deal = true, opts: { status?: string; callerCrosspost?: boolean | null } = {}) {
  const post = { id: "p1", userId: "u1", premiumRail: true, campaignId: "c1", status: opts.status ?? "SCHEDULED", publishTransport: null as string | null, publishJobId: null, publishHandoff: null };
  const targets: Target[] = [{ id: "t1", scheduledPostId: "p1", connectedAccountId: "ig1", swelloUseAccountDefaults: false, igFacebookCrosspost: opts.callerCrosspost ?? null }];
  const account = { userId: "u1", campaignId: "c1", provider: "PARTNER", platform: "INSTAGRAM", disconnectedAt: null, swelloAccountMapping: { facebookLinked } };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    scheduledPost: {
      findUnique: vi.fn(async () => ({ ...post, campaign: { boostedFacebookCrosspost: deal } })),
      update: vi.fn(async ({ where, data }: { where: { publishTransport: null }; data: { publishTransport: string } }) => {
        if (post.publishTransport !== where.publishTransport) throw new Error("transport race");
        post.publishTransport = data.publishTransport;
        return post;
      }),
    },
    postTarget: {
      findMany: vi.fn(async ({ where }: { where: { scheduledPostId: string; igFacebookCrosspost?: null; connectedAccount?: Record<string, unknown> } }) => targets
        .filter(t => t.scheduledPostId === where.scheduledPostId && (!("igFacebookCrosspost" in where) || t.igFacebookCrosspost === where.igFacebookCrosspost))
        .filter(() => !where.connectedAccount || Object.entries(where.connectedAccount).every(([k, v]) => (account as Record<string, unknown>)[k] === v))
        .map(t => ({ ...t, connectedAccount: { swelloAccountMapping: account.swelloAccountMapping } }))),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; igFacebookCrosspost: null }; data: { igFacebookCrosspost: boolean } }) => {
        const t = targets.find(x => x.id === where.id && x.igFacebookCrosspost === where.igFacebookCrosspost);
        if (t) t.igFacebookCrosspost = data.igFacebookCrosspost;
        return { count: t ? 1 : 0 };
      }),
      findFirst: vi.fn(async () => targets.find(t => t.swelloUseAccountDefaults || t.igFacebookCrosspost !== null) ?? null),
    },
  };
  return { tx, post, targets };
}
const intent = (tx: unknown) => ({ origin: "CREATOR_API" as const, userId: "u1", campaignId: "c1", hasVideo: true, hasTargets: true, willPublish: true, premiumRail: true, tx: tx as never });

beforeEach(() => vi.clearAllMocks());

it.each([
  { linked: true, deal: true, expected: true },
  { linked: false, deal: true, expected: false },
  { linked: null, deal: true, expected: false },
  { linked: true, deal: false, expected: false },
])("deal $deal + facebookLinked $linked → target $expected, SWELLO_PENDING, no throw", async ({ linked, deal, expected }) => {
  const { tx, post, targets } = fakeTx(linked, deal);
  await expect(createScheduledPostRow(intent(tx), async () => ({ id: "p1" }))).resolves.toEqual({ id: "p1" });
  expect(targets[0].igFacebookCrosspost).toBe(expected);
  expect(post.publishTransport).toBe("SWELLO_PENDING");
  // Swello authorization owns the debit, so the creation charge is deferred.
  expect(hooks.charge).not.toHaveBeenCalled();
});

it("a failed selection with only the INHERITED default does not throw, and charges normally", async () => {
  const { tx, post, targets } = fakeTx(true, true, { status: "PENDING_APPROVAL" });
  await expect(createScheduledPostRow(intent(tx), async () => ({ id: "p1" }))).resolves.toEqual({ id: "p1" });
  expect(targets[0].igFacebookCrosspost).toBe(true); // inherit still ran
  expect(post.publishTransport).toBeNull();
  expect(hooks.charge).toHaveBeenCalledOnce();
});

it("a failed selection still throws when the CALLER chose cross-post", async () => {
  const { tx } = fakeTx(true, true, { status: "PENDING_APPROVAL", callerCrosspost: false });
  await expect(createScheduledPostRow(intent(tx), async () => ({ id: "p1" }))).rejects.toThrow("Explicit Swello consent could not retain its publishing transport.");
  expect(hooks.charge).not.toHaveBeenCalled();
});
