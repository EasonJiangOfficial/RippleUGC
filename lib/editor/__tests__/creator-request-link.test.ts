/**
 * Creator notifications open their linked planner row or an existing unlinked
 * request's owner-scoped detail. Deleted requests retain the generic fallback.
 * No notification may name a missing planner row or synthesize one.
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

  it("opens an existing unlinked request directly, with an encoded ID", () => {
    expect(creatorEditRequestLink(null, "request a/b")).toBe("/editing/requests/request%20a%2Fb");
  });

  it("percent-encodes the id rather than splicing it in raw", () => {
    expect(creatorEditRequestLink("a b&c=d")).toBe(
      "/posts/create?tab=planner&post=a%20b%26c%3Dd",
    );
  });

  it("keeps linked requests on the planner", () => {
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

  it("DELIVERED for an unlinked request lands on its own detail", async () => {
    rows.set("er_2", {
      creatorUserId: "u1",
      title: "Old board request",
      caption: null,
      scheduledPostId: null,
    });

    await notifyCreatorRequestDelivered("er_2");

    expect(sent[0]!.linkUrl).toBe("/editing/requests/er_2");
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

  it("/editing still resolves — it is never deleted", () => {
    // Old links are in inboxes and in pre-deploy Stripe success_urls; they
    // cannot be recalled, so the route may not simply be deleted.
    //
    // ⚠️ WHAT IT RESOLVES TO CHANGED. This used to assert a `redirect(` to
    // /posts/create, from the 2026-08-08 ruling that retired the standalone
    // board. Production has since RE-PORTED the board as a real page
    // (app/editing/page.tsx, "everything this creator has sent to their
    // editor"), gated server-side by `requireEditingAccess`. The property this
    // case actually protects — the URL still resolves, and it is access-gated
    // rather than open — is asserted against that page.
    const source = read("app/editing/page.tsx");
    expect(source).toMatch(/export default async function \w+/);
    expect(source).toMatch(/requireEditingAccess\(\)/);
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

  it("does not use the post-only Editing queue as an unlinked-request destination", () => {
    const source = read("lib/editor/notifications.ts")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    // Comments explain the reversal at length and name the old path; the code
    // may not. (Strip first — this repo has shipped that inversion four times.)
    expect(source).not.toMatch(/["'`]\/editing["'`]/);
    expect(source).toMatch(/creatorEditRequestLink/);
  });
});
