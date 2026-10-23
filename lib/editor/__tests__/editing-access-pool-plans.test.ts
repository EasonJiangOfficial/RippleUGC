/**
 * The Ripple editor POOL stays PRO / MAX / ADMIN (owner, 2026-10-21: *"only
 * availbe on max and pro plan unless assigned an editor"*). Widening
 * `canUseEditing` for an assigned editor must not widen the pool: a LITE
 * creator is still refused at `createEditRequest`'s plan gate, before any
 * credit or database code runs.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { createEditRequest, EDIT_REQUEST_ELIGIBLE_PLANS } from "@/lib/editor/requests";
import { canUseEditing } from "@/lib/editor/editing-access";

describe("the editor pool stays Pro / Max", () => {
  it("lists exactly PRO, MAX and ADMIN", () => {
    expect([...EDIT_REQUEST_ELIGIBLE_PLANS].sort()).toEqual(["ADMIN", "MAX", "PRO"]);
  });

  it.each(["LITE", "FREE"] as const)("refuses a %s creator at createEditRequest", async (plan) => {
    const result = await createEditRequest({
      creatorUserId: "c1",
      plan,
      referenceVideoId: "ref-1",
    });
    expect(result).toMatchObject({ ok: false, status: 403, reason: "PLAN_NOT_ELIGIBLE" });
  });

  it("a LITE creator with an assigned editor may hand off, but not to the pool", () => {
    expect(canUseEditing("LITE", true)).toBe(true);
    expect(canUseEditing("LITE", false)).toBe(false);
  });
});
