/**
 * DB-BACKED settlement tests for the staff-sheet write-back (run through
 * `scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts`; env.sh supplies the
 * lane DATABASE_URL and the Sheets stub on QA_STUB_BASE). The real writer
 * appends the row, the stub's staff simulator fills `post_link`, the real
 * sweep settles.
 *
 *   boosted-writeback-03  partial staff publish settles EVERY target
 *                         (lib/sheets/handoff-writeback.ts:640-665).
 *   boosted-writeback-05  50 permanently-missing SHEET_WRITTEN rows starve a
 *                         newer, answered row forever (:436-453, batch of 50,
 *                         scheduledAt asc, nothing excluded).
 *   boosted-writeback-08  re-entry after a crash between the target CAS and
 *                         the mint loop never mints for the claimed target
 *                         (:639-665 claim, :690-728 mint only over `claimed`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { appendScheduledPostRow } from "@/lib/sheets/handoff-writer";
import { getHandoffSheetConfig } from "@/lib/sheets/handoff-config";
import { syncStaffPublishedHandoffs } from "@/lib/sheets/handoff-writeback";

const STUB = process.env.QA_STUB_BASE ?? "http://localhost:4102";
const USER = "qa-user-creator-boosted-writeback";
const CAMP = "bw-test-camp-settle";
const RUN = `t${Date.now().toString(36)}`;
const minute = (ms: number) => new Date(Math.floor(ms / 60e3) * 60e3);

async function partnerHandle(id: string, platform: "TIKTOK" | "YOUTUBE" | "FACEBOOK") {
  return prisma.connectedAccount.create({
    data: { id, userId: USER, platform, platformUserId: `partner:${id}`, username: id, accessToken: "", provider: "PARTNER" as never, providerAccountId: `partner:${id}`, campaignId: CAMP },
  });
}
async function post(id: string, scheduledAt: Date, handoff: "SHEET_PENDING" | "SHEET_WRITTEN", accountIds: string[]) {
  const p = await prisma.scheduledPost.create({
    data: { id, userId: USER, campaignId: CAMP, description: id, hashtags: "#qa", scheduledAt, status: "SCHEDULED", premiumRail: true, publishHandoff: handoff as never, publishHandoffAt: handoff === "SHEET_WRITTEN" ? new Date() : null },
  });
  for (const [i, connectedAccountId] of accountIds.entries()) await prisma.postTarget.create({ data: { id: `${id}-t${i}`, scheduledPostId: id, connectedAccountId } });
  return p;
}
async function append(postId: string) {
  const cfg = getHandoffSheetConfig();
  if (!cfg.configured) throw new Error("sheet not configured");
  const r = await appendScheduledPostRow({ postId, config: cfg.value, now: new Date() });
  if (!r.ok) throw new Error(`append failed: ${r.kind} ${r.error}`);
}
async function staffFill(body: Record<string, unknown>) {
  const r = await fetch(`${STUB}/qa/staff/fill`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`staff fill ${r.status}`);
}
const TT = `bw-t-tt-${RUN}`, YT = `bw-t-yt-${RUN}`, FB = `bw-t-fb-${RUN}`;

describe("staff-sheet write-back settlement (lane DB + stub)", () => {
  beforeAll(async () => {
    await prisma.campaign.upsert({ where: { id: CAMP }, update: {}, create: { id: CAMP, userId: USER, name: "settle tests", fulfilment: "BOOSTED" as never, boostedAt: new Date() } });
    await partnerHandle(TT, "TIKTOK"); await partnerHandle(YT, "YOUTUBE"); await partnerHandle(FB, "FACEBOOK");
  }, 60_000);
  afterAll(async () => {
    const posts = await prisma.scheduledPost.findMany({ where: { id: { contains: RUN } }, select: { id: true } });
    const ids = posts.map((p) => p.id);
    await prisma.platformPost.deleteMany({ where: { connectedAccountId: { in: [TT, YT, FB] } } });
    await prisma.postLog.deleteMany({ where: { scheduledPostId: { in: ids } } });
    await prisma.postTarget.deleteMany({ where: { scheduledPostId: { in: ids } } });
    await prisma.scheduledPost.deleteMany({ where: { id: { in: ids } } });
    await prisma.connectedAccount.deleteMany({ where: { id: { in: [TT, YT, FB] } } });
    await prisma.$disconnect();
  }, 60_000);

  it("boosted-writeback-03: one TikTok link on a three-platform post leaves YouTube and Facebook SCHEDULED", async () => {
    const id = `bw-p3-${RUN}`;
    await post(id, minute(Date.now() + 5 * 3600e3), "SHEET_PENDING", [TT, YT, FB]);
    await append(id);
    await staffFill({ postId: id, postLink: `https://www.tiktok.com/@${TT}/video/7400000000000000031` });
    const r = await syncStaffPublishedHandoffs();
    expect(r.settledIds).toContain(id);
    const targets = await prisma.postTarget.findMany({ where: { scheduledPostId: id }, orderBy: { id: "asc" }, select: { connectedAccountId: true, status: true, platformPostId: true } });
    const byAcct = Object.fromEntries(targets.map((t) => [t.connectedAccountId, t]));
    expect(byAcct[TT].status).toBe("PUBLISHED");
    expect(byAcct[TT].platformPostId).toBe("7400000000000000031");
    // INVARIANT: a target no link accounts for was not published. Both flip to
    // PUBLISHED, the parent goes PUBLISHED, and the creator is emailed "live on
    // 3 platforms" (lane repro: post cmtob93fx000js5wl3is3gve5).
    expect(byAcct[YT].status).toBe("SCHEDULED");
    expect(byAcct[FB].status).toBe("SCHEDULED");
  }, 120_000);

  it("boosted-writeback-08: re-entry after a crash between the target CAS and the mint never mints", async () => {
    const id = `bw-crash-${RUN}`;
    await post(id, minute(Date.now() + 5 * 3600e3), "SHEET_PENDING", [TT]);
    await append(id);
    await staffFill({ postId: id, postLink: `https://www.tiktok.com/@${TT}/video/7400000000000000088` });
    // The crashed pass got exactly this far (claim written, process died).
    await prisma.postTarget.updateMany({ where: { scheduledPostId: id }, data: { status: "PUBLISHED", publishedAt: new Date(), platformPostId: "7400000000000000088" } });
    const r = await syncStaffPublishedHandoffs();
    expect(r.settledIds).toContain(id);
    const target = await prisma.postTarget.findFirst({ where: { scheduledPostId: id }, select: { id: true, platformPostId: true, platformPost: { select: { id: true } } } });
    const marker = await prisma.scheduledPost.findUnique({ where: { id }, select: { publishHandoff: true } });
    expect(marker?.publishHandoff).toBe("SHEET_PUBLISHED");
    // INVARIANT: a PUBLISHED target with a platformPostId is tracked. It is not.
    expect(target?.platformPost).not.toBeNull();
  }, 120_000);

  it("boosted-writeback-05: 50 permanently-missing older rows starve a newer answered row", async () => {
    const stuck: string[] = [];
    const base = Date.now() - 40 * 86400e3;
    for (let i = 0; i < 50; i++) {
      const id = `bw-stuck-${RUN}-${String(i).padStart(2, "0")}`;
      stuck.push(id);
      await post(id, minute(base + i * 60e3), "SHEET_WRITTEN", [TT]); // never in the sheet
    }
    const fresh = `bw-fresh-${RUN}`;
    await post(fresh, minute(Date.now() + 6 * 3600e3), "SHEET_PENDING", [TT]);
    await append(fresh);
    await staffFill({ postId: fresh, variant: "good" });
    let settled = false;
    for (let tick = 0; tick < 5 && !settled; tick++) settled = (await syncStaffPublishedHandoffs()).settledIds.includes(fresh);
    // clean the stuck rows before asserting, so a red here cannot starve the next file
    await prisma.postTarget.deleteMany({ where: { scheduledPostId: { in: stuck } } });
    await prisma.scheduledPost.deleteMany({ where: { id: { in: stuck } } });
    // INVARIANT: a staff-answered row settles within a few ticks regardless of
    // how many unsettleable rows are older than it. It never does.
    expect(settled).toBe(true);
  }, 300_000);
});
