/**
 * Finding (1), notice spam: one refused POST /v1/schedule used to send up to
 * three "Choose a new time for your Boosted post" notifications for one post
 * (the cause, then a SIBLING_REFUSED one per sibling), keyed per operation.
 * Required: exactly ONE creator notification per post per revision; the
 * PostLog keeps one line per operation (refuseSwelloScheduleInTx, unchanged).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  ops: [] as Array<Record<string, unknown>>,
  ledger: new Map<string, number>(),
  inbox: new Map<string, { title: string; body: string }>(),
  emails: 0,
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  swelloOperation: { findMany: async () => f.ops.map(op => ({ ...op })) },
  creditLedgerEntry: { findMany: async ({ where }: any) => where.idempotencyKey.in.filter((key: string) => f.ledger.has(key)).map((key: string) => ({ idempotencyKey: key, amountCredits: { toNumber: () => f.ledger.get(key)! } })) },
  swelloAccountMapping: { findUnique: async ({ where }: any) => ({ platform: where.id === "m-yt" ? "YOUTUBE" : where.id === "m-tt" ? "TIKTOK" : "INSTAGRAM", connectedAccount: { username: `fixture_${where.id.slice(2)}` } }) },
  notification: { updateMany: async ({ where, data }: any) => { if (!f.inbox.has(where.dedupeKey)) return { count: 0 }; f.inbox.set(where.dedupeKey, { ...f.inbox.get(where.dedupeKey)!, ...data }); return { count: 1 }; } },
} }));
// The real service's contract: a dedupeKey collision is a no-op (no row, no email).
vi.mock("@/lib/notification-service", () => ({ createNotification: async ({ dedupeKey, title, body }: any) => {
  if (f.inbox.has(dedupeKey)) return { ok: true, deduped: true };
  f.inbox.set(dedupeKey, { title, body }); f.emails++;
  return { ok: true, notificationId: dedupeKey };
} }));
import { notifySwelloScheduleRefused } from "../unknown-schedule-reconciliation";
import { swelloRefusalCopy } from "../refusal-copy";

const op = (id: string, over: Record<string, unknown>) => ({ id, action: "SCHEDULE", revision: 1, state: "INTENT", refusalCode: null, remoteContentId: null, remotePostId: null, firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, accountMappingId: `m-${id}`, requestBody: {}, ...over });
const live = (id: string) => op(id, { state: "RECEIPT_CONFIRMED", remoteContentId: 100 + id.length, remotePostId: `remote-${id}`, firstAttemptAt: new Date(), attemptToken: "t" });
/** What a committed refusal leaves: the op REFUSED, its share in the ledger. */
const refuse = (id: string, code: string, credits = 0.5) => {
  const row = f.ops.find(o => o.id === id)!;
  Object.assign(row, { state: "REFUSED", refusalCode: code });
  if (credits) f.ledger.set(`swello:share:${id}`, credits);
};
const notify = (id: string, code: string) => notifySwelloScheduleRefused({ userId: "creator", scheduledPostId: "post", operationId: id, code, refundedCredits: 999 });

beforeEach(() => { f.ops = []; f.ledger = new Map(); f.inbox = new Map(); f.emails = 0; });

describe("one refusal notice per post and revision", () => {
  it("a refused POST at save (cause + 2 SIBLING_REFUSED): ONE row, ONE email, rewritten to the whole story", async () => {
    f.ops = [op("ig", {}), op("tt", {}), op("yt", {})];
    refuse("ig", "VIDEO_UNREACHABLE"); await notify("ig", "VIDEO_UNREACHABLE");
    refuse("tt", "SIBLING_REFUSED"); await notify("tt", "SIBLING_REFUSED");
    refuse("yt", "SIBLING_REFUSED"); await notify("yt", "SIBLING_REFUSED");
    expect([...f.inbox.keys()]).toEqual(["swello-refused:post:r1"]);
    expect(f.emails).toBe(1);
    expect(f.inbox.get("swello-refused:post:r1")).toEqual({
      title: "Choose a new time for your Boosted post",
      body: `${swelloRefusalCopy("VIDEO_UNREACHABLE")} Nothing was posted. Your 1.5 credits were returned.`,
    });
  });

  it("a partial refusal (1 refused, 2 live) names the account and its credits; nothing says Swello", async () => {
    f.ops = [live("ig"), live("tt"), op("yt", {})];
    refuse("yt", "ACCOUNT_UNSCHEDULABLE"); await notify("yt", "ACCOUNT_UNSCHEDULABLE");
    const notice = f.inbox.get("swello-refused:post:r1")!;
    expect(notice).toEqual({
      title: "Part of your Boosted post was not scheduled",
      body: `@fixture_yt on YouTube was not scheduled. ${swelloRefusalCopy("ACCOUNT_UNSCHEDULABLE")} Its 0.5 credits came back.`,
    });
    expect(notice.body + notice.title).not.toMatch(/swello/i);
  });

  it("credits come from the ledger: a blocked refund claims none (refundedCredits is ignored)", async () => {
    f.ops = [live("ig"), op("yt", {})];
    refuse("yt", "NOT_RECEIVED", 0); await notify("yt", "NOT_RECEIVED");
    expect(f.inbox.get("swello-refused:post:r1")!.body).toBe(`@fixture_yt on YouTube was not scheduled. ${swelloRefusalCopy("NOT_RECEIVED")}`);
  });

  it("two refusals notified at once (Promise.all): one row, and it ends with both", async () => {
    f.ops = [live("ig"), op("tt", {}), op("yt", {})];
    refuse("tt", "NOT_RECEIVED"); refuse("yt", "NOT_RECEIVED");
    await Promise.all([notify("tt", "NOT_RECEIVED"), notify("yt", "NOT_RECEIVED")]);
    expect(f.inbox.size).toBe(1); expect(f.emails).toBe(1);
    expect(f.inbox.get("swello-refused:post:r1")!.body).toBe(`@fixture_tt on TikTok and @fixture_yt on YouTube were not scheduled. ${swelloRefusalCopy("NOT_RECEIVED")} Their 1 credits came back.`);
  });

  it("a retry of the same notice changes nothing", async () => {
    f.ops = [op("ig", {})];
    refuse("ig", "LEAD_TIME"); await notify("ig", "LEAD_TIME");
    const first = f.inbox.get("swello-refused:post:r1");
    await notify("ig", "LEAD_TIME");
    expect(f.inbox.get("swello-refused:post:r1")).toEqual(first); expect(f.emails).toBe(1);
  });

  it("a new revision (reschedule) gets its own notice", async () => {
    f.ops = [op("ig", { state: "REFUSED", refusalCode: "VIDEO_UNREACHABLE" }), op("ig2", { revision: 2, accountMappingId: "m-ig" })];
    f.ledger.set("swello:share:ig", 0.5); await notify("ig", "VIDEO_UNREACHABLE");
    refuse("ig2", "NOT_RECEIVED"); await notify("ig2", "NOT_RECEIVED");
    expect([...f.inbox.keys()]).toEqual(["swello-refused:post:r1", "swello-refused:post:r2"]);
    expect(f.inbox.get("swello-refused:post:r2")!.body).toBe(`${swelloRefusalCopy("NOT_RECEIVED")} Nothing was posted. Your 0.5 credits were returned.`);
  });
});

describe("AUTH-NOTICE: a trial reel refused at authorization was never charged", () => {
  it("says it wasn't posted and the other platforms still post, never that credits came back", async () => {
    f.ops = [op("ig", {}), op("tt", {})];
    refuse("ig", "TRIAL_REEL_NOT_ELIGIBLE", 0); await notify("ig", "TRIAL_REEL_NOT_ELIGIBLE");
    const notice = f.inbox.get("swello-refused:post:r1")!;
    expect(notice).toEqual({
      title: "Part of your Boosted post was not scheduled",
      body: "@fixture_ig on Instagram was not scheduled. Instagram hasn't turned on trial reels for this account yet, so this one wasn't posted. Your other platforms still post.",
    });
    expect(notice.body).not.toMatch(/credit/i);
  });

  it("F3: a PRE-FUNDED post's trial reel refused at authorization says its credits are back (post+revision refund key)", async () => {
    f.ops = [op("ig", {}), op("tt", {})];
    refuse("ig", "TRIAL_REEL_NOT_ELIGIBLE", 0);
    f.ledger.set("swello:trial-reel-refused:post:r1", 0.5);
    await notify("ig", "TRIAL_REEL_NOT_ELIGIBLE");
    expect(f.inbox.get("swello-refused:post:r1")!.body).toBe(`@fixture_ig on Instagram was not scheduled. ${swelloRefusalCopy("TRIAL_REEL_NOT_ELIGIBLE")} Its 0.5 credits came back.`);
  });

  it("a trial reel Swello refused after the charge keeps 'the credits for it are back'", async () => {
    f.ops = [op("ig", {}), live("tt")];
    refuse("ig", "TRIAL_REEL_DAILY_CAP"); await notify("ig", "TRIAL_REEL_DAILY_CAP");
    expect(f.inbox.get("swello-refused:post:r1")!.body).toBe(`@fixture_ig on Instagram was not scheduled. ${swelloRefusalCopy("TRIAL_REEL_DAILY_CAP")} Its 0.5 credits came back.`);
  });
});
