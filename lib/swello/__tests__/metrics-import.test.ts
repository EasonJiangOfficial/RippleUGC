import { beforeEach, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({transaction:vi.fn(),find:vi.fn(),link:vi.fn(),origin:vi.fn(),snapshot:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{$transaction:mocks.transaction}}));
vi.mock("../platform-post-link",()=>({linkSwelloPlatformPostInTx:mocks.link}));
vi.mock("../boosted-metrics-origin",()=>({isVerifiedSwelloMetricsOriginInTx:mocks.origin}));
vi.mock("@/lib/analytics/view-snapshots",()=>({appendViewSnapshot:mocks.snapshot}));
import { importSwelloPostMetrics } from "../metrics-import";
import type { SwelloPost } from "../types";
const now=new Date("2026-09-08T12:00:00Z");
const observation={stats:{views:0,likes:null,comments:null}} as SwelloPost;
const run=(metricsAsOf:string|null,patch={})=>importSwelloPostMetrics({operationId:"op",userId:"user",observation,metricsAsOf,...patch},{now:()=>now});
beforeEach(()=>{vi.clearAllMocks();mocks.transaction.mockImplementation(fn=>fn({swelloOperation:{findUnique:mocks.find}}));});
it.each([null,"bad","2026-09-09T00:00:00Z"])("invalid time %s performs no database work",async time=>{expect(await run(time)).toEqual({status:"STALE"});expect(mocks.transaction).not.toHaveBeenCalled();});
it("refuses foreign tenant before linking",async()=>{mocks.find.mockResolvedValue({scheduledPost:{userId:"foreign"}});expect(await run(now.toISOString())).toEqual({status:"REFUSED"});expect(mocks.link).not.toHaveBeenCalled();});
it("refuses stale expected version before linking",async()=>{mocks.find.mockResolvedValue({version:2,scheduledPost:{userId:"user"}});expect(await run(now.toISOString(),{expectedVersion:1})).toEqual({status:"STALE"});expect(mocks.link).not.toHaveBeenCalled();});
function publishedFixture() {
  const postedAt = new Date("2026-09-08T10:00:00Z");
  const url = "https://www.instagram.com/reel/synthetic123/";
  const op = { id: "op", version: 1, scheduledPostId: "post", remotePostId: "instagram_1", remoteAccountId: 1, remoteContentId: 2, remotePostedAt: postedAt, remoteUrl: url, clientReference: "ref", accountMapping: { connectedAccountId: "account" } };
  const update = vi.fn();
  mocks.find.mockResolvedValue({ ...op, scheduledPost: { userId: "user" } });
  mocks.link.mockResolvedValue(true); mocks.origin.mockResolvedValue(true);
  mocks.transaction.mockImplementation(fn => fn({
    swelloOperation: { findUnique: mocks.find, findUniqueOrThrow: vi.fn().mockResolvedValue(op) },
    postTarget: { findFirst: vi.fn().mockResolvedValue({ id: "target" }) },
    platformPost: { findUnique: vi.fn().mockResolvedValue({ id: "platform-post", platform: "INSTAGRAM", postedAt, connectedAccount: { userId: "user", campaign: null }, viewsFrozen: false, excludeFromEarnings: false, markedIrrelevantAt: null, manualEarningsOverride: null, swelloMetricsAsOf: null, viewsSyncedAt: null, viewCount: 2, likeCount: 3, commentCount: 4 }), update },
    siteSettings: { findUnique: vi.fn().mockResolvedValue({ viewFreezeDays: 30 }) },
  }));
  const documented = { object: "post", id: op.remotePostId, platform: "instagram", account: "synthetic", content_id: 2, status: "posted", url, posted_at: postedAt.toISOString(), stats: { views: 8, likes: null, comments: null } } as SwelloPost;
  return { documented, update };
}
it("imports documented content and stable post identity without a GET account_id", async () => {
  const { documented, update } = publishedFixture();
  expect(await run(now.toISOString(), { observation: documented })).toEqual({ status: "APPLIED" });
  expect(update).toHaveBeenCalledWith({ where: { id: "platform-post" }, data: { swelloMetricsAsOf: now, viewCount: 8, viewsSyncedAt: now } });
});
it.each([null, "REF"])("K19: an echoed client_reference of %j is no contradiction", async echo => {
  const { documented } = publishedFixture();
  expect(await run(now.toISOString(), { observation: { ...documented, client_reference: echo } })).toEqual({ status: "APPLIED" });
});
it.each([{ account_id: 99 }, { content_id: 99 }, { content_id: undefined }, { id: "instagram_foreign" }, { url: "https://www.instagram.com/reel/foreign/" }, { client_reference: "foreign" }])("refuses conflicting identity %j", async patch => {
  const { documented, update } = publishedFixture();
  expect(await run(now.toISOString(), { observation: { ...documented, ...patch } })).toEqual({ status: "REFUSED" });
  expect(update).not.toHaveBeenCalled();
});
