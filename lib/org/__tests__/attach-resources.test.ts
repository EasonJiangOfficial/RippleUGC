/**
 * Org resource attachment helpers (lesson/step joins).
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    orgResource: { findMany },
    orgResourceFolder: {},
    lessonOrgResource: {},
    roadmapStepOrgResource: {},
  },
}));

vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  uploadBuffer: vi.fn(),
}));

import {
  findOwnedOrgResourceIds,
  orgResourceIdsSchema,
  MAX_ATTACHED_ORG_RESOURCES,
} from "@/lib/org/resources";

describe("orgResourceIdsSchema", () => {
  it("accepts an empty list and caps length", () => {
    expect(orgResourceIdsSchema.parse([])).toEqual([]);
    expect(
      orgResourceIdsSchema.safeParse(
        Array.from({ length: MAX_ATTACHED_ORG_RESOURCES + 1 }, (_, i) => `id${i}`),
      ).success,
    ).toBe(false);
  });
});

describe("findOwnedOrgResourceIds", () => {
  beforeEach(() => {
    findMany.mockReset();
  });

  it("preserves request order and drops unknown ids", async () => {
    findMany.mockResolvedValue([{ id: "a" }, { id: "c" }]);
    await expect(findOwnedOrgResourceIds("org1", ["a", "b", "c", "a"])).resolves.toEqual([
      "a",
      "c",
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: { brandId: "org1", id: { in: ["a", "b", "c"] } },
      select: { id: true },
    });
  });

  it("returns [] without querying when empty", async () => {
    await expect(findOwnedOrgResourceIds("org1", [])).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
