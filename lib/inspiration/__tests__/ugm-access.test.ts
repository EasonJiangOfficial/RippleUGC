/**
 * UGM students get the inspiration library on LITE (owner, 2026-09-30):
 * *"allow students in UGM to have access to inspriatoin library even if theyre
 * on lite"*.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  hasInspirationAccess,
  UGM_COMMUNITY_BRAND_ID,
} from "@/lib/inspiration/ugm-access";

function client(memberOf: string[] | "throws") {
  const count = vi.fn(async ({ where }: { where: { creatorId: string; brandId: string } }) => {
    if (memberOf === "throws") throw new Error("db down");
    return memberOf.includes(where.brandId) ? 1 : 0;
  });
  return { brandMembership: { count } } as never as Parameters<typeof hasInspirationAccess>[2] & {
    brandMembership: { count: typeof count };
  };
}

describe("hasInspirationAccess", () => {
  it("allows a LITE UGM student", async () => {
    const c = client([UGM_COMMUNITY_BRAND_ID]);
    expect(await hasInspirationAccess("u1", "LITE", c)).toBe(true);
    expect(c.brandMembership.count).toHaveBeenCalledWith({
      where: { creatorId: "u1", brandId: UGM_COMMUNITY_BRAND_ID },
      take: 1,
    });
  });

  it("blocks a LITE user who is not in UGM (another community does not count)", async () => {
    expect(await hasInspirationAccess("u1", "LITE", client(["some-other-org"]))).toBe(false);
  });

  it("allows PRO, MAX and ADMIN without a membership read", async () => {
    for (const plan of ["PRO", "MAX", "ADMIN"] as const) {
      const c = client([]);
      expect(await hasInspirationAccess("u1", plan, c)).toBe(true);
      expect(c.brandMembership.count).not.toHaveBeenCalled();
    }
  });

  it("keeps a lapsed FREE UGM member blocked: the grant is LITE-only", async () => {
    const c = client([UGM_COMMUNITY_BRAND_ID]);
    expect(await hasInspirationAccess("u1", "FREE", c)).toBe(false);
    expect(c.brandMembership.count).not.toHaveBeenCalled();
  });

  it("fails closed when the membership read throws", async () => {
    expect(await hasInspirationAccess("u1", "LITE", client("throws"))).toBe(false);
  });
});
