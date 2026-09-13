import { describe, expect, it, vi } from "vitest";
import { linkFacebookCrosspostInTx, postedFacebookIdentity } from "../facebook-crosspost-link";

const facebook = { requested: true, status: "posted", post_id: "fb_123", url: "https://www.facebook.com/reel/987/?tracking=1", error: null, stats: { views: 9 } };

describe("Facebook cross-post identity", () => {
  it("requires posted plus exact provider id and canonical Facebook URL", () => {
    expect(postedFacebookIdentity(facebook)).toEqual({ postId: "fb_123", url: "https://www.facebook.com/reel/987/" });
    for (const value of [{ ...facebook, status: "assigned" }, { ...facebook, post_id: null }, { ...facebook, url: "https://evil.test/reel/987/" }, { ...facebook, requested: false }]) expect(postedFacebookIdentity(value)).toBeNull();
  });
  it("preserves the validated identity in a Facebook watch URL", () => {
    expect(postedFacebookIdentity({ ...facebook, url: "https://facebook.com/watch?v=video_42&utm_source=x" })).toEqual({ postId: "fb_123", url: "https://facebook.com/watch?v=video_42" });
    for (const url of ["https://facebook.com/watch", "https://facebook.com/watch?v=%2Fbad", "https://facebook.com/watch?v=one&v=two", "https://facebook.com/reel/"]) expect(postedFacebookIdentity({ ...facebook, url })).toBeNull();
  });
  it("links only one unowned Facebook row under the exact account", async () => {
    const tx = { platformPost: { findMany: vi.fn().mockResolvedValue([{ id: "fb-row", platform: "FACEBOOK", scheduledPostTargetId: null, facebookCrosspostTargetId: null }]), updateMany: vi.fn().mockResolvedValue({ count: 1 }) } };
    await expect(linkFacebookCrosspostInTx(tx as never, { targetId: "ig-target", connectedAccountId: "ig-account", facebook })).resolves.toBe("linked");
    expect(tx.platformPost.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ connectedAccountId: "ig-account", platform: "FACEBOOK" }) }));
    expect(tx.platformPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { facebookCrosspostTargetId: "ig-target" } }));
  });
  it("fails closed on duplicate, Instagram-owned, or absent rows", async () => {
    for (const rows of [[], [{ id: "ig", platform: "INSTAGRAM", scheduledPostTargetId: "ig-target", facebookCrosspostTargetId: null }], [{ id: "a", platform: "FACEBOOK" }, { id: "b", platform: "FACEBOOK" }]]) {
      const tx = { platformPost: { findMany: vi.fn().mockResolvedValue(rows), updateMany: vi.fn() } };
      expect(await linkFacebookCrosspostInTx(tx as never, { targetId: "ig-target", connectedAccountId: "ig-account", facebook })).not.toBe("linked");
      expect(tx.platformPost.updateMany).not.toHaveBeenCalled();
    }
  });
});
