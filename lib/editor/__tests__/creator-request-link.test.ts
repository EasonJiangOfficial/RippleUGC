/**
 * WHERE A CREATOR'S EDIT-REQUEST NOTIFICATION LANDS (owner, 2026-08-08).
 *
 * ═══ THE DEFECT THIS EXISTS TO PREVENT ═════════════════════════════════════
 * Three creator notifications — EDIT_REQUEST_DELIVERED,
 * EDIT_REQUEST_RETURNED_TO_POOL, EDIT_REQUEST_CANCELLED — pointed at `/editing`,
 * the standalone board. The owner then retired that page: *"editing shouldnt be
 * it's own page. this should be built into the plan post flow and also the auto
 * poster slideout when I click on a row."* A notification that survives its
 * destination is worse than no notification, so each one now deep-links to THE
 * PLANNER ROW the request belongs to.
 *
 * ⚠️ THE FALLBACK IS NOT AN AFTERTHOUGHT. Requests raised from the old board
 * have `scheduledPostId = NULL` (Q12.6 minted the planner row LATER, from the
 * delivered video). Those notifications must still land somewhere real, so they
 * go to the planner itself — never to a URL with `post=undefined` in it, which
 * is exactly what a naive template produces.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const rows = new Map<string, Record<string, unknown>>();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    editRequest: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        return rows.get(where.id) ?? null;
      }),
    },
  },
}));

const sent: Array<{ type: string; linkUrl?: string }> = [];
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (params: { type: string; linkUrl?: string }) => {
    sent.push(params);
    return { ok: true, notificationId: `n_${sent.length}` };
  }),
}));

import {
  CREATOR_PLANNER_PATH,
  creatorEditRequestLink,
  notifyCreatorRequestCancelled,
  notifyCreatorRequestDelivered,
  notifyCreatorRequestReturnedToPool,
} from "@/lib/editor/notifications";

beforeEach(() => {
  rows.clear();
  sent.length = 0;
  vi.clearAllMocks();
});

describe("creatorEditRequestLink", () => {
  it("deep-links to the planner row when the request has one", () => {
    expect(creatorEditRequestLink("post_123")).toBe(
      "/posts/create?tab=planner&post=post_123",
    );
  });

  it.each([[null], [undefined], [""], ["   "]])(
    "falls back to the planner (never a URL naming a missing row) for %p",
    (value) => {
      const link = creatorEditRequestLink(value as string | null | undefined);
      expect(link).toBe(CREATOR_PLANNER_PATH);
      expect(link).not.toContain("post=");
    },
  );

  it("percent-encodes the id rather than splicing it in raw", () => {
    expect(creatorEditRequestLink("a b&c=d")).toBe(
      "/posts/create?tab=planner&post=a%20b%26c%3Dd",
    );
  });

  it("never points at the retired standalone page", () => {
    expect(creatorEditRequestLink("post_1")).not.toContain("/editing");
    expect(CREATOR_PLANNER_PATH).not.toContain("/editing");
  });
});

describe("the three creator notifications carry that link", () => {
  it("DELIVERED opens the row the delivery belongs to", async () => {
    rows.set("er_1", {
      creatorUserId: "u1",
      title: "Gym bag essentials",
      caption: null,
      scheduledPostId: "post_9",
    });

    await notifyCreatorRequestDelivered("er_1");

    expect(sent).toHaveLength(1);
    expect(sent[0]!.type).toBe("EDIT_REQUEST_DELIVERED");
    expect(sent[0]!.linkUrl).toBe("/posts/create?tab=planner&post=post_9");
  });

  it("DELIVERED for a legacy board request lands on the planner, not a broken row link", async () => {
    rows.set("er_2", {
      creatorUserId: "u1",
      title: "Old board request",
      caption: null,
      scheduledPostId: null,
    });

    await notifyCreatorRequestDelivered("er_2");

    expect(sent[0]!.linkUrl).toBe(CREATOR_PLANNER_PATH);
  });

  it("RETURNED_TO_POOL opens the row", async () => {
    rows.set("er_3", { title: "Cold plunge", caption: null, scheduledPostId: "post_3" });

    await notifyCreatorRequestReturnedToPool("er_3", "u1");

    expect(sent[0]!.type).toBe("EDIT_REQUEST_RETURNED_TO_POOL");
    expect(sent[0]!.linkUrl).toBe("/posts/create?tab=planner&post=post_3");
  });

  it("CANCELLED opens the row — the refund message is about a post the creator still owns", async () => {
    rows.set("er_4", { scheduledPostId: "post_4" });

    await notifyCreatorRequestCancelled("er_4", "u1", 4, "DELIVERY_TIMEOUT");

    expect(sent[0]!.type).toBe("EDIT_REQUEST_CANCELLED");
    expect(sent[0]!.linkUrl).toBe("/posts/create?tab=planner&post=post_4");
  });

  it("CANCELLED still notifies when the row read comes back empty", async () => {
    // The request was hard-deleted between the sweep's write and this read.
    // Losing the LINK is acceptable; losing the notification (and with it the
    // only word the creator gets about their refund) is not.
    await notifyCreatorRequestCancelled("gone", "u1", 4);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.linkUrl).toBe(CREATOR_PLANNER_PATH);
  });
});

describe("the destination is a page, and it honours the link", () => {
  const read = (rel: string) =>
    readFileSync(path.join(process.cwd(), rel), "utf8");

  it("/editing still resolves, and a creator with no way in lands on the planner", () => {
    // Old links are in inboxes and in pre-deploy Stripe success_urls; they
    // cannot be recalled, so the route may not simply be deleted.
    //
    // ⚠️ SUPERSEDED IMPLEMENTATION, SAME CONTRACT (v2/catchup merge repair).
    // This asserted `redirect(` + `/posts/create` in the page itself, because
    // /editing had been reduced to a redirect stub (2026-08-08, "editing stops
    // being its own page"). Production REVERSED that on 2026-08-19 (#1367,
    // "Bring back the creator Editing page, built on ScheduledPost") — the
    // route now renders a real board. Both halves of what this case actually
    // guards still hold, so both are still asserted, just where they now live:
    //   · the route resolves — it renders a page, which is strictly better for
    //     an old link than a redirect;
    //   · a creator with no editing lands on the PLANNER, not a dead end —
    //     `EDITING_FALLBACK_HREF` in the page's own server guard.
    const source = read("app/editing/page.tsx");
    expect(source).toMatch(/export default async function EditingPage/);
    expect(source).toMatch(/requireEditingAccess\(\)/);
    const guard = read("app/editing/require-editing-access.ts");
    expect(guard).toMatch(/EDITING_FALLBACK_HREF = "\/posts\/create"/);
    expect(guard).toMatch(/redirect\(EDITING_FALLBACK_HREF\)/);
  });

  it("Auto Poster reads the ?post= parameter the link sets", () => {
    // A well-formed deep link that nothing consumes is still a dead link. This
    // is the other half of the contract, in the file that has to keep it.
    const source = read("app/posts/create/page.tsx")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(source).toMatch(/searchParams\.get\("post"\)/);
    expect(source).toMatch(/setSlideoutOpen\(true\)/);
  });

  it("no creator notification anywhere still points at /editing", () => {
    const source = read("lib/editor/notifications.ts")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    // Comments explain the reversal at length and name the old path; the code
    // may not. (Strip first — this repo has shipped that inversion four times.)
    expect(source).not.toMatch(/["'`]\/editing["'`]/);
    expect(source).toMatch(/creatorEditRequestLink/);
  });
});
