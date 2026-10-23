import { describe, expect, it, vi } from "vitest";
import { renderSwelloPublicationEmail } from "../publication-email";
import { enqueueSwelloPublicationEmailInTx } from "../publication-email";
import type { Prisma } from "@prisma/client";

function fixture() {
  const rows = new Map<string, { id: string }>();
  const target = { id: "target", connectedAccountId: "account", status: "PUBLISHED", publishedAt: new Date("2026-11-01T08:31:00Z"), providerPostId: "remote", igFacebookCrosspost: true, connectedAccount: { platform: "INSTAGRAM", username: "creator" } };
  const tx = {
    user: { findUnique: vi.fn().mockResolvedValue({ email: "creator@example.invalid", emailOnPostSuccess: true }) },
    postTarget: { findMany: vi.fn().mockResolvedValue([target]) },
    swelloOperation: { findMany: vi.fn().mockResolvedValue([{ action: "SCHEDULE", remoteAccountId: 1, remotePostId: "remote", remoteStatus: "posted", remoteUrl: "https://instagram.com/reel/abc/", remoteScheduledFor: new Date("2026-11-01T08:30:00Z"), accountMapping: { connectedAccountId: "account", remoteAccountId: 1 } }]) },
    emailOutbox: {
      findUnique: vi.fn(async ({ where }: { where: { messageKey: string } }) => rows.get(where.messageKey) ?? null),
      create: vi.fn(async ({ data }: { data: { messageKey: string } }) => {
        if (rows.has(data.messageKey)) throw new Error("unique key");
        const row = { id: "email" }; rows.set(data.messageKey, row); return row;
      }),
    },
  };
  const event = { operationId: "op", postId: "post", targetId: "target", userId: "user" };
  const run = () => enqueueSwelloPublicationEmailInTx(tx as unknown as Prisma.TransactionClient, event, () => "https://instagram.com/reel/abc/");
  return { tx, rows, target, run };
}

describe("Swello publication email", () => {
  it("uses the transaction outbox and one stable key across repeated/concurrent observations", async () => {
    const f = fixture();
    await Promise.all([f.run(), f.run()]);
    await f.run();
    expect([...f.rows.keys()]).toEqual(["swello-publication:op"]);
    expect(f.tx.emailOutbox.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ costOwnerUserId: "user", status: "PENDING" }) }));
  });
  it("does not enqueue on pending targets or an opted-out owner", async () => {
    const f = fixture();
    f.target.status = "SCHEDULED";
    await f.run();
    f.target.status = "PUBLISHED";
    f.tx.user.findUnique.mockResolvedValue({ email: "creator@example.invalid", emailOnPostSuccess: false });
    await f.run();
    expect(f.tx.emailOutbox.create).not.toHaveBeenCalled();
  });
  it("propagates an outbox failure so the caller transaction rolls back, then permits retry", async () => {
    const f = fixture();
    f.tx.emailOutbox.create.mockRejectedValueOnce(new Error("outbox unavailable"));
    await expect(f.run()).rejects.toThrow("outbox unavailable");
    expect(f.rows.size).toBe(0);
    await f.run();
    expect(f.rows.size).toBe(1);
  });
  it("shows each destination outcome, UTC assignment, and never infers Facebook publication", () => {
    const html = renderSwelloPublicationEmail("INSTAGRAM", [
      { platform: "INSTAGRAM", username: "<creator>", status: "PUBLISHED", assignedAt: new Date("2026-11-01T08:30:00Z"), publishedAt: new Date("2026-11-01T08:31:00Z"), url: "https://instagram.com/reel/abc/", facebookCrosspost: true },
      { platform: "TIKTOK", username: "creator", status: "SCHEDULED", assignedAt: null, publishedAt: null, url: null, facebookCrosspost: false },
      { platform: "YOUTUBE", username: "creator", status: "FAILED", assignedAt: null, publishedAt: null, url: null, facebookCrosspost: false },
    ]);
    expect(html).toContain("Instagram is live");
    // F10: display names, never the raw enum.
    expect(html).not.toContain("INSTAGRAM");
    expect(html).toContain("<strong>TikTok · @creator</strong>");
    expect(html).toContain("2026-11-01 08:30:00 UTC");
    expect(html).toContain("Pending");
    expect(html).toContain("Failed");
    expect(html).toContain("Facebook: Scheduled via Instagram. Publication is tracked separately.");
    expect(html).not.toContain("Facebook is live");
    expect(html).toContain("&lt;creator&gt;");
  });
  it("EMAIL: the Snapchat caveat sits only on a live Snapchat row, on its own line", () => {
    const html = renderSwelloPublicationEmail("SNAPCHAT", [
      { platform: "SNAPCHAT", username: "live_snap", status: "PUBLISHED", assignedAt: null, publishedAt: new Date("2026-11-01T08:31:00Z"), url: null, facebookCrosspost: false },
      { platform: "SNAPCHAT", username: "pending_snap", status: "SCHEDULED", assignedAt: null, publishedAt: null, url: null, facebookCrosspost: false },
      { platform: "TIKTOK", username: "creator", status: "PUBLISHED", assignedAt: null, publishedAt: new Date("2026-11-01T08:31:00Z"), url: null, facebookCrosspost: false },
    ]);
    expect(html.split("Snapchat may limit reach").length - 1).toBe(1);
    expect(html).toContain("Published: 2026-11-01 08:31:00 UTC<br>Snapchat may limit reach on some videos, so it may not show on the page.");
    const pending = html.slice(html.indexOf("pending_snap"), html.indexOf("TikTok"));
    expect(pending).not.toContain("Snapchat may limit reach");
  });
  it("EMAIL: every line of a row is separated by <br>, Facebook included", () => {
    const html = renderSwelloPublicationEmail("INSTAGRAM", [
      { platform: "INSTAGRAM", username: "creator", status: "PUBLISHED", assignedAt: null, publishedAt: new Date("2026-11-01T08:31:00Z"), url: "https://instagram.com/reel/abc/", facebookCrosspost: true },
    ]);
    expect(html).toContain('View live post</a><br>Facebook: Scheduled via Instagram.');
  });
});
