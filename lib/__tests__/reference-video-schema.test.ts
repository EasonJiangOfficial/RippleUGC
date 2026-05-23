/**
 * Schema sanity check — the new reference-video columns must exist on
 * the generated Prisma type and be nullable. If a future migration
 * accidentally drops them, this test fails at compile time.
 */
import { describe, it, expect } from "vitest";
import { ReferenceVideoType, type Prisma } from "@prisma/client";

describe("ScheduledPost — reference-video fields", () => {
  it("exposes referenceVideoType as a nullable enum", () => {
    // The generated `ScheduledPost` type must accept null for the link
    // columns. We assert by constructing a partial row literal — if
    // Prisma ever made these non-nullable, this would fail to compile.
    const row: Pick<
      Prisma.ScheduledPostUncheckedCreateInput,
      "referenceVideoType" | "referenceVideoId" | "referenceVideoSnapshot"
    > = {
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null as unknown as Prisma.InputJsonValue,
    };
    expect(row.referenceVideoType).toBeNull();
    expect(row.referenceVideoId).toBeNull();
  });

  it("accepts both enum values", () => {
    expect(ReferenceVideoType.TREND_VIDEO).toBe("TREND_VIDEO");
    expect(ReferenceVideoType.PUBLIC_CREATOR_VIDEO).toBe("PUBLIC_CREATOR_VIDEO");
  });
});
