/**
 * Tests for PATCH+DELETE /api/org/members/[creatorId]/reminders/[reminderId].
 *
 * Contract:
 *  - orgKind gating identical to the parent route;
 *  - *** the reminder is located by the path id AND membership.brandId === the
 *    session org AND membership.creatorId === the path creator. An id belonging
 *    to another org is a 404, never a 403 — a 403 would confirm the id exists
 *    somewhere. The AUTHOR predicate was removed on 2026-08-09 (owner: "whoever
 *    set it doesnt matter"), so a COLLEAGUE on the same org CAN now complete,
 *    snooze, edit and delete a reminder somebody else set — those assertions
 *    below are INVERTED. The cross-org ones are untouched and are now the ONLY
 *    boundary, so they are also STRENGTHENED to assert the predicate itself
 *    rather than only a stubbed empty result. ***
 *  - `done: true/false` is the acknowledge / un-acknowledge lifecycle edge;
 *  - `dueOn` is the reschedule edge AND the snooze mechanism (no snooze column);
 *  - validation runs BEFORE the lookup so a malformed body never probes for ids.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mockRequireOrgSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  creatorReminder: { findFirst: vi.fn(), update: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  PATCH,
  DELETE,
} from "@/app/api/org/members/[creatorId]/reminders/[reminderId]/route";

function stubOrg(brandId = "org-A", userId = "manager-1") {
  mockRequireOrgSession.mockResolvedValue({
    userId,
    brandId,
    teamRole: "MANAGER" as const,
    error: null,
  });
}

const url = (q = "?orgKind=brand") =>
  `http://localhost/api/org/members/creator-1/reminders/r1${q}`;
const patchReq = (body: unknown, q = "?orgKind=brand") =>
  new NextRequest(url(q), {
    method: "PATCH",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
const delReq = (q = "?orgKind=brand") =>
  new NextRequest(url(q), { method: "DELETE" });
const params = (creatorId = "creator-1", reminderId = "r1") => ({
  params: Promise.resolve({ creatorId, reminderId }),
});

const updated = {
  id: "r1",
  dueOn: "2026-08-14",
  body: "note",
  doneAt: null as Date | null,
  createdAt: new Date("2026-08-01T10:00:00.000Z"),
  createdByUserId: "manager-1",
  createdBy: { name: "Morgan Manager", brandName: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  stubOrg();
  mockPrisma.creatorReminder.findFirst.mockResolvedValue({ id: "r1" });
  mockPrisma.creatorReminder.update.mockResolvedValue(updated);
  mockPrisma.creatorReminder.delete.mockResolvedValue({ id: "r1" });
});

describe("orgKind + auth gating", () => {
  it.each(["", "?orgKind=nope", "?orgKind=brand&orgKind=community"])(
    "PATCH rejects orgKind %s before auth or queries",
    async (q) => {
      const res = await PATCH(patchReq({ done: true }, q), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.creatorReminder.update).not.toHaveBeenCalled();
    },
  );

  it("DELETE rejects a missing orgKind before auth", async () => {
    const res = await DELETE(delReq(""), params());
    expect(res.status).toBe(400);
    expect(mockRequireOrgSession).not.toHaveBeenCalled();
    expect(mockPrisma.creatorReminder.delete).not.toHaveBeenCalled();
  });

  it("propagates a guard error without writing", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await PATCH(patchReq({ done: true }), params());
    expect(res.status).toBe(403);
    expect(mockPrisma.creatorReminder.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.creatorReminder.update).not.toHaveBeenCalled();
  });
});

describe("*** org scoping — a foreign reminder id is a 404, not a 403 ***", () => {
  it("scopes the lookup by session org AND path creator — and NOT by author", async () => {
    stubOrg("org-A", "manager-1");
    await PATCH(patchReq({ done: true }), params("creator-1", "r1"));
    // INVERTED 2026-08-09: `createdByUserId: "manager-1"` used to be part of
    // this exact object. It is asserted ABSENT now, by full equality, so it
    // cannot creep back in unnoticed.
    expect(mockPrisma.creatorReminder.findFirst).toHaveBeenCalledWith({
      where: {
        id: "r1",
        membership: { brandId: "org-A", creatorId: "creator-1" },
      },
      select: { id: true },
    });
  });

  /**
   * BOTH INVERTED, 2026-08-09. These asserted "*** a COLLEAGUE on the SAME org
   * cannot mark my reminder done ***" and "... cannot delete my reminder ***".
   * The owner reversed it: "whoever set it doesnt matter ... it should just show
   * the reminder to whoever is logged in", plus "the reminder should have a
   * complete button". A reminder a colleague can SEE on their dashboard but
   * cannot COMPLETE would be worse than not showing it at all.
   *
   * The old versions only stubbed `findFirst -> null`, which would have passed
   * even with the predicate removed. These assert the real thing: the lookup
   * MATCHES and the write HAPPENS.
   */
  it("*** a COLLEAGUE on the SAME org CAN complete a reminder they didn't set ***", async () => {
    stubOrg("org-A", "manager-2");
    mockPrisma.creatorReminder.findFirst.mockResolvedValue({ id: "r1" });
    const res = await PATCH(patchReq({ done: true }), params());
    expect(res.status).toBe(200);
    expect(mockPrisma.creatorReminder.update).toHaveBeenCalledTimes(1);
    expect(
      mockPrisma.creatorReminder.findFirst.mock.calls[0][0].where.createdByUserId,
    ).toBeUndefined();
  });

  it("*** a COLLEAGUE on the SAME org CAN delete a reminder they didn't set ***", async () => {
    stubOrg("org-A", "manager-2");
    mockPrisma.creatorReminder.findFirst.mockResolvedValue({ id: "r1" });
    const res = await DELETE(delReq(), params());
    expect(res.status).toBe(200);
    expect(mockPrisma.creatorReminder.delete).toHaveBeenCalledWith({
      where: { id: "r1" },
    });
  });

  /* ── CROSS-ORG ISOLATION: UNCHANGED IN INTENT, STRENGTHENED IN PROOF ───── */

  it("org B PATCHing org A's reminder id gets 404 and writes NOTHING", async () => {
    stubOrg("org-B", "manager-2");
    // The scoped lookup simply does not match — that is the isolation.
    mockPrisma.creatorReminder.findFirst.mockResolvedValue(null);
    const res = await PATCH(patchReq({ done: true }), params());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Reminder not found" });
    expect(mockPrisma.creatorReminder.update).not.toHaveBeenCalled();
    // ...and prove the ORG predicate is what did it, rather than the stub. With
    // the author half gone this single line is the whole tenant boundary.
    expect(
      mockPrisma.creatorReminder.findFirst.mock.calls[0][0].where.membership,
    ).toEqual({ brandId: "org-B", creatorId: "creator-1" });
  });

  it("org B DELETEing org A's reminder id gets 404 and deletes NOTHING", async () => {
    stubOrg("org-B", "manager-2");
    mockPrisma.creatorReminder.findFirst.mockResolvedValue(null);
    const res = await DELETE(delReq(), params());
    expect(res.status).toBe(404);
    expect(mockPrisma.creatorReminder.delete).not.toHaveBeenCalled();
    expect(
      mockPrisma.creatorReminder.findFirst.mock.calls[0][0].where.membership,
    ).toEqual({ brandId: "org-B", creatorId: "creator-1" });
  });

  it("the PATH creator is bound too — an id under a DIFFERENT creator is a 404", async () => {
    stubOrg("org-A", "manager-1");
    mockPrisma.creatorReminder.findFirst.mockResolvedValue(null);
    const res = await PATCH(patchReq({ done: true }), params("creator-9", "r1"));
    expect(res.status).toBe(404);
    expect(
      mockPrisma.creatorReminder.findFirst.mock.calls[0][0].where.membership
        .creatorId,
    ).toBe("creator-9");
  });

  it("the update targets the id returned by the SCOPED lookup", async () => {
    mockPrisma.creatorReminder.findFirst.mockResolvedValue({ id: "scoped-id" });
    await PATCH(patchReq({ done: true }), params());
    expect(mockPrisma.creatorReminder.update.mock.calls[0][0].where).toEqual({
      id: "scoped-id",
    });
  });

  it("the PATCH response re-attributes the row to the VIEWER correctly", async () => {
    // The row was set by manager-1; manager-2 is completing it.
    stubOrg("org-A", "manager-2");
    mockPrisma.creatorReminder.update.mockResolvedValue({
      ...updated,
      createdByUserId: "manager-1",
    });
    const body = await (
      await PATCH(patchReq({ done: true }), params())
    ).json();
    expect(body.reminder.createdByName).toBe("Morgan Manager");
    expect(body.reminder.createdByYou).toBe(false);
    // The author relation must be joined on the UPDATE too, or the name is null.
    expect(
      mockPrisma.creatorReminder.update.mock.calls[0][0].include.createdBy
        .select,
    ).toEqual({ name: true, brandName: true });
  });
});

describe("lifecycle — acknowledge / un-acknowledge", () => {
  it("done:true stamps doneAt (the reminder leaves the dashboard for good)", async () => {
    await PATCH(patchReq({ done: true }), params());
    const data = mockPrisma.creatorReminder.update.mock.calls[0][0].data;
    expect(data.doneAt).toBeInstanceOf(Date);
  });

  it("done:false clears doneAt (undo a mis-click)", async () => {
    await PATCH(patchReq({ done: false }), params());
    expect(mockPrisma.creatorReminder.update.mock.calls[0][0].data.doneAt).toBeNull();
  });

  it("400s a non-boolean done", async () => {
    const res = await PATCH(patchReq({ done: "yes" }), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorReminder.update).not.toHaveBeenCalled();
  });
});

describe("lifecycle — snooze is a dueOn rewrite, not a fourth state", () => {
  it("accepts a dueOn and writes ONLY that column", async () => {
    await PATCH(patchReq({ dueOn: "2026-08-21" }), params());
    expect(mockPrisma.creatorReminder.update.mock.calls[0][0].data).toEqual({
      dueOn: "2026-08-21",
    });
  });

  it("stores the snoozed date as a verbatim string, never a Date", async () => {
    await PATCH(patchReq({ dueOn: "2026-08-21" }), params());
    const data = mockPrisma.creatorReminder.update.mock.calls[0][0].data;
    expect(data.dueOn).toBe("2026-08-21");
    expect(data.dueOn).not.toBeInstanceOf(Date);
  });

  it("400s an invalid snooze date without writing", async () => {
    for (const bad of ["2026-02-30", "next tuesday", "2026-08-21T00:00:00Z"]) {
      vi.clearAllMocks();
      stubOrg();
      mockPrisma.creatorReminder.findFirst.mockResolvedValue({ id: "r1" });
      const res = await PATCH(patchReq({ dueOn: bad }), params());
      expect(res.status).toBe(400);
      expect(mockPrisma.creatorReminder.update).not.toHaveBeenCalled();
    }
  });
});

describe("body edit + empty patch", () => {
  it("400s an empty patch rather than issuing a no-op write", async () => {
    const res = await PATCH(patchReq({}), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorReminder.update).not.toHaveBeenCalled();
  });

  it("400s an unparseable JSON body", async () => {
    const res = await PATCH(patchReq("nope"), params());
    expect(res.status).toBe(400);
  });

  it("400s an over-long body edit", async () => {
    const res = await PATCH(patchReq({ body: "x".repeat(2001) }), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorReminder.update).not.toHaveBeenCalled();
  });

  it("validates BEFORE the lookup, so a bad body never probes for ids", async () => {
    await PATCH(patchReq({ done: "nope" }), params());
    expect(mockPrisma.creatorReminder.findFirst).not.toHaveBeenCalled();
  });

  it("accepts a combined done + dueOn + body patch", async () => {
    await PATCH(
      patchReq({ done: true, dueOn: "2026-09-01", body: " fixed " }),
      params(),
    );
    const data = mockPrisma.creatorReminder.update.mock.calls[0][0].data;
    expect(data.dueOn).toBe("2026-09-01");
    expect(data.body).toBe("fixed");
    expect(data.doneAt).toBeInstanceOf(Date);
  });
});

describe("DELETE", () => {
  it("deletes the scoped row and returns ok", async () => {
    mockPrisma.creatorReminder.findFirst.mockResolvedValue({ id: "scoped-id" });
    const res = await DELETE(delReq(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockPrisma.creatorReminder.delete).toHaveBeenCalledWith({
      where: { id: "scoped-id" },
    });
  });
});
