/**
 * The editor's edit-request board is ORG-SCOPED, per seat.
 *
 * THE DEFECT THIS PINS: `listEditorEditRequests` filtered on `creatorUserId`
 * and status only. There was no `brandId` term at all, while main's equivalent
 * (lib/editor/pool-queue.ts) has always paired the task's org with the
 * creator's membership in that SAME org, and lib/editor/auth.ts spells out why
 * a flat set is the leak: "an assignment in org A [pairing] with a membership
 * in org B [leaks] a creator from an org the editor holds no seat in".
 *
 * It matters here more than anywhere, because this board hands out SIGNED
 * DOWNLOAD URLS for the creator's raw clips (editor-requests.ts). A creator who
 * belongs to Brand A and Community B would expose Brand A's raw footage to
 * Community B's editor.
 *
 * The where clause is asserted rather than the result set, because the leak is
 * a MISSING TERM: any fake row store would answer whatever the (absent) term
 * asked, and prove nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const captured = vi.hoisted(() => ({ where: null as Record<string, any> | null }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    editRequest: {
      findMany: async (args: Record<string, any>) => {
        captured.where = args.where;
        return [];
      },
    },
  },
}));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: async () => "https://signed.example/x",
}));

import { listEditorEditRequests } from "@/lib/editing/editor-requests";

beforeEach(() => {
  captured.where = null;
});

describe("listEditorEditRequests — per-seat org scope", () => {
  it("pairs each seat's brandId with a membership in that SAME seat", async () => {
    await listEditorEditRequests("editor-1", ["creator-1"], ["brand-A", "org-B"]);
    const where = captured.where!;
    expect(where.creatorUserId).toEqual({ in: ["creator-1"] });

    const seatDisjuncts = (where.OR as Record<string, any>[]).filter(
      (d) => d.brandId !== null,
    );
    expect(seatDisjuncts).toHaveLength(2);
    for (const seat of ["brand-A", "org-B"]) {
      const d = seatDisjuncts.find((x) => x.brandId === seat);
      expect(d, `no disjunct for seat ${seat}`).toBeTruthy();
      // The double scope: the request's org AND the creator's membership are
      // pinned to the same seat. This is the term that was missing entirely.
      expect(d!.creator.creatorMemberships.some.brandId).toBe(seat);
    }
  });

  it("never widens to a flat `brandId: { in: [...] }`", async () => {
    await listEditorEditRequests("editor-1", ["creator-1"], ["brand-A", "org-B"]);
    const where = captured.where!;
    // A flat `in` is the cross-org leak lib/editor/auth.ts warns about: it lets
    // a request filed under A pair with a membership in B.
    expect(where.brandId).toBeUndefined();
    for (const d of where.OR as Record<string, any>[]) {
      expect(typeof d.brandId === "object" && d.brandId !== null).toBe(false);
    }
  });

  it("still shows a null-brand request, so today's board does not go empty", async () => {
    // Every request written today carries `brandId: null` (own content, no
    // org). `creatorUserIds` has already fenced those to this editor's own
    // assigned students, so the null disjunct is the fence, not a hole.
    await listEditorEditRequests("editor-1", ["creator-1"], ["brand-A"]);
    const where = captured.where!;
    expect(
      (where.OR as Record<string, any>[]).some((d) => d.brandId === null),
    ).toBe(true);
  });

  it("returns nothing, and queries nothing, when the editor holds no seat", async () => {
    expect(await listEditorEditRequests("editor-1", ["creator-1"], [])).toEqual([]);
    expect(captured.where).toBeNull();
  });
});
