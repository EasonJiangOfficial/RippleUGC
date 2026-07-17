/**
 * GET /api/posts/[id]/events — impersonation cross-tenant scope (P1-GATE2 F2).
 *
 * The SSE event stream carries a post's live status / creativePhase / footage /
 * scheduling fan-out. The acting id is the impersonated member M, so a bare
 * `{ id, userId: M }` ownership match legitimately returns M's post even when it
 * belongs to a campaign owned by ANOTHER brand M is also a member of. A leader
 * "viewing as" M (bound to org A) must NOT be able to subscribe to a post on
 * org B's campaign. Admit iff the post's CAMPAIGN is owned by the bound org
 * (`scopeOrgId`); a campaignless post is denied fail-closed. Denial returns 404
 * (never reveal a foreign id exists) and opens NO Redis subscriber. Non-
 * impersonated self-access is byte-identical.
 *
 * Prisma mocked; real scopeControlledCampaignIds runs against it. SIM-VS-LIVE:
 * proves the tenant-filter logic + that no subscriber is opened on denial, NOT a
 * real Redis subscription or a live impersonation cookie.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const scheduledPostFindFirstMock = vi.fn();
const campaignFindManyMock = vi.fn();
const createSubscriberMock = vi.fn();

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findFirst: (a: unknown) => scheduledPostFindFirstMock(a) },
    campaign: { findMany: (a: unknown) => campaignFindManyMock(a) },
  },
}));
vi.mock("@/lib/redis-pubsub", () => ({
  createSubscriber: () => createSubscriberMock(),
}));

import { GET } from "@/app/api/posts/[id]/events/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

/** Owning-org tenant rows resolved by scopeControlledCampaignIds. */
const TENANT: Record<
  string,
  { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }
> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

/** A stub IORedis subscriber whose lifecycle we can assert + tear down. */
function stubSubscriber() {
  return {
    subscribe: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
    unsubscribe: vi.fn().mockResolvedValue(undefined),
    quit: vi.fn().mockResolvedValue(undefined),
  };
}

/** Request whose signal we can abort to fire the route's stream cleanup. */
function reqWith(controller: AbortController): NextRequest {
  return new NextRequest("http://localhost/api/posts/post-1/events", {
    signal: controller.signal,
  });
}
const params = { params: Promise.resolve({ id: "post-1" }) };

function viewingAs(scopeOrgId: string) {
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}
function selfSession() {
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: MEMBER,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
}

let openControllers: AbortController[] = [];
function newController(): AbortController {
  const c = new AbortController();
  openControllers.push(c);
  return c;
}

beforeEach(() => {
  vi.clearAllMocks();
  openControllers = [];
  campaignFindManyMock.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve(
        (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
  );
  createSubscriberMock.mockImplementation(() => stubSubscriber());
});

afterEach(() => {
  // Fire each opened stream's abort cleanup (clearInterval + unsubscribe) so the
  // 30s heartbeat timer never leaks into the next test / teardown.
  for (const c of openControllers) c.abort();
});

describe("GET /api/posts/[id]/events — impersonation tenant scope", () => {
  it("404s a leader (bound to org A) subscribing to a post on a FOREIGN brand-B campaign — NO subscriber opened", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue({ id: "post-1", campaignId: "campB" });

    const res = await GET(reqWith(newController()), params);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Not found");
    // A denied request must open no Redis connection.
    expect(createSubscriberMock).not.toHaveBeenCalled();
  });

  it("404s (fail-closed) a post with NO campaign linkage under impersonation — scope resolver never consulted, no subscriber", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue({ id: "post-1", campaignId: null });

    const res = await GET(reqWith(newController()), params);
    expect(res.status).toBe(404);
    // A campaignless post short-circuits BEFORE the tenant lookup.
    expect(campaignFindManyMock).not.toHaveBeenCalled();
    expect(createSubscriberMock).not.toHaveBeenCalled();
  });

  it("404s when the post is not owned by the acting member at all", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(null);

    const res = await GET(reqWith(newController()), params);
    expect(res.status).toBe(404);
    expect(createSubscriberMock).not.toHaveBeenCalled();
  });

  it("streams a post on the BOUND org's campaign (200) and opens the subscriber", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue({ id: "post-1", campaignId: "campA" });

    const res = await GET(reqWith(newController()), params);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/event-stream");
    // The subscriber is opened only AFTER the tenant guard admits the post.
    expect(createSubscriberMock).toHaveBeenCalledTimes(1);
  });

  it("self-session (not impersonating) is byte-identical: a foreign brand-B post still streams, scope resolver never runs", async () => {
    selfSession();
    scheduledPostFindFirstMock.mockResolvedValue({ id: "post-1", campaignId: "campB" });

    const res = await GET(reqWith(newController()), params);
    expect(res.status).toBe(200);
    expect(campaignFindManyMock).not.toHaveBeenCalled();
    expect(createSubscriberMock).toHaveBeenCalledTimes(1);
  });
});
