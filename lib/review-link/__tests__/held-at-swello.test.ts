/**
 * Spec §2.2 (owner, 2026-10-16): the public review link is an approval door
 * too, and a held Boosted post is already scheduled with Swello when the
 * reviewer decides. The link used to refuse every non-null transport.
 */
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ findUnique: vi.fn(), updateMany: vi.fn(), decide: vi.fn(), notify: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findUnique: m.findUnique, updateMany: m.updateMany } } }));
vi.mock("@/lib/messaging", () => ({ handleApprovalDecision: m.decide }));
vi.mock("@/lib/notification-service", () => ({ createNotification: m.notify }));
import { applyReviewLinkDecision } from "@/lib/review-link/actions";

const held = (publishTransport: string | null) => ({ publishTransport, status: "PENDING_APPROVAL", rejectionReason: null, reviewDecidedVia: null, userId: "creator", videoId: "vid" });
beforeEach(() => {
  vi.clearAllMocks();
  m.updateMany.mockResolvedValue({ count: 1 });
  m.decide.mockResolvedValue({ success: true, swello: "AT_SWELLO" });
  m.notify.mockResolvedValue(undefined);
});

it.each(["SWELLO", "SWELLO_PENDING"])("decides a held Boosted post owned by %s, pinning that transport in the stamp", async transport => {
  m.findUnique.mockResolvedValueOnce(held(transport)).mockResolvedValueOnce({ status: "SCHEDULED", rejectionReason: null });
  const result = await applyReviewLinkDecision("post", "brand", "APPROVED", null, "token");
  expect(result).toMatchObject({ ok: true, applied: true });
  expect(m.updateMany.mock.calls[0][0].where).toMatchObject({ id: "post", publishTransport: transport, status: "PENDING_APPROVAL" });
  expect(m.decide).toHaveBeenCalledWith("post", null, "APPROVED", expect.any(String), expect.any(String), undefined, expect.objectContaining({ viaPublicLink: true }));
});

it("passes the deadline refusal through with its code (409) and rolls the stamp back", async () => {
  m.findUnique.mockResolvedValueOnce(held("SWELLO"));
  m.decide.mockResolvedValue({ success: false, error: "Approval came after the deadline, so this post was taken off the schedule. Pick a new time.", code: "BOOSTED_APPROVAL_TOO_LATE" });
  expect(await applyReviewLinkDecision("post", "brand", "APPROVED", null, "token")).toEqual({
    ok: false, status: 409, code: "BOOSTED_APPROVAL_TOO_LATE",
    error: "Approval came after the deadline, so this post was taken off the schedule. Pick a new time.",
  });
  expect(m.updateMany).toHaveBeenCalledTimes(2);
  expect(m.updateMany.mock.calls[1][0].data).toMatchObject({ reviewDecidedVia: null });
});

it("still refuses a post owned by any other transport", async () => {
  m.findUnique.mockResolvedValueOnce(held("PFM"));
  expect(await applyReviewLinkDecision("post", "brand", "APPROVED", null, "token")).toMatchObject({ ok: false, status: 409 });
  expect(m.decide).not.toHaveBeenCalled();
});
