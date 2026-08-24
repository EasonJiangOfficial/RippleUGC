/**
 * The pure rules for the editor's OUTBOUND files.
 *
 * The one that matters most is `confirmedDeliveriesQuery`: `uploadedAt` NULL
 * means the object never arrived in storage, and a listing that forgets to
 * filter it shows the creator a file whose download 404s. `PostEditAsset`
 * documents that trap on the inbound side; this test is why the outbound side
 * cannot repeat it — both read paths call this one function.
 */
import { describe, it, expect } from "vitest";
import {
  MAX_DELIVERIES_PER_ROUND,
  admitDeliveryBatch,
  clampDeliverySizeBytes,
  confirmedDeliveriesQuery,
  deliveryKindFromVideoMime,
} from "@/lib/editing/edit-deliveries";

describe("confirmedDeliveriesQuery — the phantom-file filter", () => {
  it("EXCLUDES rows whose upload never finished", () => {
    expect(confirmedDeliveriesQuery("post-1").where).toEqual({
      scheduledPostId: "post-1",
      uploadedAt: { not: null },
    });
  });

  it("orders newest round first, then display order, then arrival", () => {
    expect(confirmedDeliveriesQuery("post-1").orderBy).toEqual([
      { revisionNumber: "desc" },
      { sortOrder: "asc" },
      { createdAt: "asc" },
    ]);
  });

  it("hands back a fresh orderBy array each call (Prisma mutates nothing shared)", () => {
    const a = confirmedDeliveriesQuery("p");
    const b = confirmedDeliveriesQuery("p");
    expect(a.orderBy).not.toBe(b.orderBy);
  });
});

describe("deliveryKindFromVideoMime", () => {
  it("labels the allowlisted families it recognises", () => {
    expect(deliveryKindFromVideoMime("video/quicktime")).toBe("VIDEO");
    expect(deliveryKindFromVideoMime("image/png")).toBe("IMAGE");
    expect(deliveryKindFromVideoMime("audio/wav")).toBe("AUDIO");
  });

  it("falls back to VIDEO, not DOCUMENT: the source row is always a Video", () => {
    expect(deliveryKindFromVideoMime("video/mp2t")).toBe("VIDEO");
    expect(deliveryKindFromVideoMime(null)).toBe("VIDEO");
  });
});

describe("admitDeliveryBatch — the per-ROUND count cap", () => {
  it("admits a batch that fits", () => {
    expect(admitDeliveryBatch({ existingCount: 3, requestedCount: 4 }).ok).toBe(true);
  });

  it("counts what is ALREADY on the round, not just the new files", () => {
    const refusal = admitDeliveryBatch({
      existingCount: MAX_DELIVERIES_PER_ROUND - 1,
      requestedCount: 2,
    });
    expect(refusal.ok).toBe(false);
    expect(refusal).toMatchObject({ status: 400, reason: "TOO_MANY_DELIVERIES" });
  });

  it("admits exactly the ceiling", () => {
    expect(
      admitDeliveryBatch({ existingCount: 0, requestedCount: MAX_DELIVERIES_PER_ROUND }).ok,
    ).toBe(true);
  });
});

describe("clampDeliverySizeBytes — a BigInt source into an Int32 column", () => {
  it("carries a normal size through", () => {
    expect(clampDeliverySizeBytes(BigInt(12_345))).toBe(12_345);
    expect(clampDeliverySizeBytes(12_345)).toBe(12_345);
  });

  it("never returns more than Int32 can hold", () => {
    expect(clampDeliverySizeBytes(BigInt(9_000_000_000))).toBe(2_147_483_647);
  });

  it("treats a missing or nonsense size as zero rather than crashing the write", () => {
    expect(clampDeliverySizeBytes(-1)).toBe(0);
    expect(clampDeliverySizeBytes(Number.NaN)).toBe(0);
  });
});
