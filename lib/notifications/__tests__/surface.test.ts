/**
 * The role-leak guard (owner 2026-08-28: *"creators shouldnt be getting
 * notificiaonts of editor stuff"*).
 *
 * The table below is the whole contract: every notification `type` this repo
 * writes, and the surface its own `linkUrl` puts it on. It is asserted against
 * the real classifier, so a future admin notification that forgets to link
 * into /admin fails here rather than in the owner's creator inbox.
 */
import { describe, it, expect } from "vitest";
import {
  notificationSurfaceFor,
  notificationSurfaceWhere,
  parseNotificationSurface,
  type NotificationSurface,
} from "@/lib/notifications/surface";

/** [notification type, the linkUrl it is written with, its surface] */
const NOTIFICATION_TABLE: ReadonlyArray<
  readonly [string, string | null, NotificationSurface]
> = [
  // ── admin surface ────────────────────────────────────────────────────────
  ["EDITOR_WITHDRAWAL_REQUESTED", "/admin?tab=editors", "admin"],
  ["VA_SHIFT_CHANGE_REQUEST", "/admin", "admin"],
  // ── editor surface ───────────────────────────────────────────────────────
  ["EDITOR_REQUEST_AVAILABLE", "/editor/marketplace", "editor"],
  ["EDITOR_REQUEST_CLAIMED", "/editor/marketplace", "editor"],
  ["EDITOR_REQUEST_RELEASED", "/editor/marketplace", "editor"],
  ["EDITOR_REQUEST_LAPSED_CANCELLED", "/editor/marketplace", "editor"],
  ["EDITOR_REQUEST_LAPSED_REOPENED", "/editor/marketplace", "editor"],
  ["EDITOR_REVISION_REQUESTED", "/editor/marketplace", "editor"],
  ["EDITOR_PAYOUT_FAILED", "/editor/earnings", "editor"],
  ["EDITOR_POOL_TASK_STALE", "/editor/queue", "editor"],
  ["EDITOR_WITHDRAWAL_SETTLED", "/editor/earnings", "editor"],
  ["EDITOR_WITHDRAWAL_CANCELLED", "/editor/earnings", "editor"],
  ["EDITOR_THROUGHPUT_STRONG", "/editor", "editor"],
  ["EDITOR_QUEUE_REMINDER", "/editor", "editor"],
  // ── creator / brand surface (unchanged behaviour) ────────────────────────
  ["EDITOR_DEADLINE_MISSED", "/editing", "creator"],
  ["EDITOR_ASSIGNMENT_REQUESTED", "/team", "creator"],
  ["EDITOR_DELIVERY_READY", "/posts/abc", "creator"],
  ["EDIT_REQUEST_CLAIMED", "/posts/create?tab=planner&post=abc", "creator"],
  ["EDIT_REQUEST_DELIVERED", "/posts/create?tab=planner&post=abc", "creator"],
  ["EDIT_REQUEST_RETURNED_TO_POOL", "/posts/create?tab=planner&post=abc", "creator"],
  ["EDIT_REQUEST_CANCELLED", "/posts/create?tab=planner&post=abc", "creator"],
  ["POST_HELD_EDIT_GATE", "/posts/abc", "creator"],
  ["POST_NEEDS_RESCHEDULE", "/posts/abc", "creator"],
  ["POST_PUBLISHED", "/posts/abc", "creator"],
  ["POST_FAILED", "/posts/abc", "creator"],
  ["BRAND_APPROVED", "/posts/abc", "creator"],
  ["BRAND_REJECTED", "/posts/abc", "creator"],
  ["BRAND_COMMENT", "/posts/abc", "creator"],
  ["BRAND_INVITE", "/invites/tok", "creator"],
  ["BRAND_INVITE_ACCEPTED", "/brand/dashboard", "creator"],
  ["ACCOUNT_DISCONNECTED", "/campaigns", "creator"],
  ["MARKETPLACE_INQUIRY", "/dashboard/inbox", "creator"],
  ["COMMUNITY_OPPORTUNITY_OPEN", "/community-view/c1?tab=opportunities", "creator"],
  ["CREDITS_REFUNDED", "/posts/abc", "creator"],
  ["CREDITS_REFUND_FAILED", "/posts/abc", "creator"],
  ["CREDITS_HELD", "/credits", "creator"],
  ["CREDITS_ADJUSTED", "/credits", "creator"],
  ["CREDIT_TOPUP_UNCREDITED", "/credits", "creator"],
  ["PAYOUT_SENT", "/creator/earnings", "creator"],
  ["PAYOUT_FAILED", "/brand/payments", "creator"],
  ["PAYOUT_CONFIRMED", "/creator/earnings", "creator"],
  ["PAYOUT_REFUNDED", "/brand/payments", "creator"],
  ["PAYOUT_INFO_CHANGED", "/creator/settings", "creator"],
  ["PAYOUT_INFO_REMINDER", "/creator/settings", "creator"],
  ["PAYMENT_SENT", "/creator/payments", "creator"],
  ["PAYMENT_FAILED", "/brand/payments", "creator"],
  ["PAYMENT_CONFIRMED", "/creator/payments", "creator"],
  ["BOOSTED_SLOT_PICKER_AVAILABLE", "/campaigns/boosted-picker", "creator"],
  ["BOOSTED_CAMPAIGN_ACTIVATION_FAILED", "/campaigns/c1", "creator"],
  ["BOOSTED_CAMPAIGN_SUSPENDED", "/campaigns/c1", "creator"],
  ["ROADMAP_STEP_DUE", "/community/roadmap", "creator"],
  ["WARMUP_REMINDER", null, "creator"],
];

describe("notificationSurfaceFor — the surface table", () => {
  it.each(NOTIFICATION_TABLE)(
    "%s (%s) belongs to the %s surface",
    (_type, linkUrl, surface) => {
      expect(notificationSurfaceFor(linkUrl)).toBe(surface);
    },
  );

  it("a link-less notification stays on the creator surface", () => {
    expect(notificationSurfaceFor(null)).toBe("creator");
    expect(notificationSurfaceFor(undefined)).toBe("creator");
    expect(notificationSurfaceFor("")).toBe("creator");
  });

  it("matches whole path segments, so /editing is NOT the editor surface", () => {
    expect(notificationSurfaceFor("/editing")).toBe("creator");
    expect(notificationSurfaceFor("/editors")).toBe("creator");
    expect(notificationSurfaceFor("/administration")).toBe("creator");
  });

  it("classifies a PATHNAME exactly like a linkUrl", () => {
    expect(notificationSurfaceFor("/admin")).toBe("admin");
    expect(notificationSurfaceFor("/editor/queue")).toBe("editor");
    expect(notificationSurfaceFor("/dashboard")).toBe("creator");
  });
});

/**
 * The VA half of the same leak. `va` was missing from STAFF_SEGMENTS, so a
 * VA's work items fell through to the creator branch and rang the CREATOR bell
 * of anyone wearing both hats.
 */
describe("notificationSurfaceFor — the VA surface", () => {
  it("VA_VIDEO_SCHEDULED (/va) is the VA surface, not the creator's", () => {
    expect(notificationSurfaceFor("/va")).toBe("va");
    expect(notificationSurfaceFor("/va/approvals")).toBe("va");
  });

  it("classifies the VA workspace PATHNAME the same way", () => {
    expect(notificationSurfaceFor("/va/dashboard")).toBe("va");
  });

  it("matches whole segments, so /vas is NOT the VA surface", () => {
    expect(notificationSurfaceFor("/vas")).toBe("creator");
  });
});

describe("parseNotificationSurface", () => {
  it("accepts the four surfaces", () => {
    expect(parseNotificationSurface("admin")).toBe("admin");
    expect(parseNotificationSurface("editor")).toBe("editor");
    expect(parseNotificationSurface("va")).toBe("va");
    expect(parseNotificationSurface("creator")).toBe("creator");
  });

  it("falls back to creator — the surface that shows no staff rows", () => {
    expect(parseNotificationSurface(null)).toBe("creator");
    expect(parseNotificationSurface("ADMIN")).toBe("creator");
    expect(parseNotificationSurface("../admin")).toBe("creator");
  });
});

describe("notificationSurfaceWhere", () => {
  it("keeps link-less rows on the creator surface", () => {
    const where = notificationSurfaceWhere("creator") as {
      OR: ReadonlyArray<Record<string, unknown>>;
    };
    // Prisma's NOT never matches NULL, so the null branch must be explicit.
    expect(where.OR).toContainEqual({ linkUrl: null });
  });

  it("a staff surface asks only for its own segment", () => {
    expect(notificationSurfaceWhere("admin")).toEqual({
      OR: [
        { linkUrl: "/admin" },
        { linkUrl: { startsWith: "/admin/" } },
        { linkUrl: { startsWith: "/admin?" } },
      ],
    });
  });

  /**
   * ⚠️ THE ONE ASYMMETRY, ASSERTED SO IT CANNOT BE "TIDIED UP". A confined VA
   * has no creator app to fall back on, so a strict /va-only filter would put
   * every link-less row somewhere they can never open. See the docblock on
   * notificationSurfaceWhere.
   */
  it("the VA surface ALSO carries the creator catch-all", () => {
    const where = notificationSurfaceWhere("va") as {
      OR: ReadonlyArray<Record<string, unknown>>;
    };
    expect(where.OR).toContainEqual({ linkUrl: "/va" });
    expect(where.OR).toContainEqual({ linkUrl: { startsWith: "/va/" } });
    // The link-less branch, which a strict staff filter would have dropped.
    expect(where.OR).toContainEqual({ linkUrl: null });
  });

  it("CONTRAST: editor and admin stay strict — they have a creator app", () => {
    for (const surface of ["admin", "editor"] as const) {
      const where = notificationSurfaceWhere(surface) as {
        OR: ReadonlyArray<Record<string, unknown>>;
      };
      expect(where.OR).not.toContainEqual({ linkUrl: null });
    }
  });

  it("a /va row is excluded from the CREATOR surface", () => {
    const where = notificationSurfaceWhere("creator") as {
      OR: ReadonlyArray<{ AND?: ReadonlyArray<Record<string, unknown>> }>;
    };
    const negations = where.OR.flatMap((clause) => clause.AND ?? []);
    expect(negations).toContainEqual({ NOT: { linkUrl: "/va" } });
  });
});
