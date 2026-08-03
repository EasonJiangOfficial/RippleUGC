/**
 * Bug C8 — the "suppress the premature failure email" branch was unreachable
 * once ANY target was live.
 *
 * worker/index.ts derived the post's final status with `published > 0` as the
 * FIRST test, so the PUBLISHING arm (which exists solely to keep the failure
 * email off a post that is still going live) could only be reached when NOTHING
 * had published. A 3-target PFM batch that succeeded on 2 and deferred the 3rd
 * to reconciliation therefore landed on PARTIALLY_PUBLISHED, which
 * worker/index.ts treats as "had an issue" — the creator was emailed "your post
 * failed" about a post that was mid-publish, and the recovery recompute flipped
 * it to PUBLISHED minutes later without ever retracting the alarm.
 *
 * The invariant these tests pin: while ANY target is unresolved the answer is
 * PUBLISHING, whatever its siblings did.
 */
import { describe, expect, it } from "vitest";
import { derivePublishStatus } from "@/lib/posts/publish-summary";

const counts = (o: Partial<Parameters<typeof derivePublishStatus>[0]>) => ({
  total: 0,
  published: 0,
  failed: 0,
  cancelled: 0,
  stillProcessing: 0,
  ...o,
});

describe("derivePublishStatus — in-flight wins over live siblings (C8)", () => {
  it("is PUBLISHING when 2 of 3 targets are live and the third is still in flight", () => {
    expect(
      derivePublishStatus(counts({ total: 3, published: 2, stillProcessing: 1 })),
    ).toBe("PUBLISHING");
  });

  it("is PUBLISHING when 1 target is live, 1 failed and 1 is still in flight", () => {
    // The post still is not finished — the in-flight target may yet go live,
    // which would make a "partially published, here is a retry link" email
    // wrong in both directions.
    expect(
      derivePublishStatus(
        counts({ total: 3, published: 1, failed: 1, stillProcessing: 1 }),
      ),
    ).toBe("PUBLISHING");
  });

  it("is PUBLISHING when nothing is live yet and one target is in flight", () => {
    expect(
      derivePublishStatus(counts({ total: 2, failed: 1, stillProcessing: 1 })),
    ).toBe("PUBLISHING");
  });
});

describe("derivePublishStatus — terminal ladder once everything has settled", () => {
  it("every target live → PUBLISHED", () => {
    expect(derivePublishStatus(counts({ total: 2, published: 2 }))).toBe(
      "PUBLISHED",
    );
  });

  it("some live, some not → PARTIALLY_PUBLISHED", () => {
    expect(
      derivePublishStatus(counts({ total: 3, published: 2, failed: 1 })),
    ).toBe("PARTIALLY_PUBLISHED");
  });

  it("a live target next to a CANCELLED one is still PARTIALLY_PUBLISHED", () => {
    expect(
      derivePublishStatus(counts({ total: 2, published: 1, cancelled: 1 })),
    ).toBe("PARTIALLY_PUBLISHED");
  });

  it("nothing live, something failed → FAILED", () => {
    expect(derivePublishStatus(counts({ total: 2, failed: 2 }))).toBe("FAILED");
  });

  it("nothing live, nothing failed, all cancelled → CANCELLED (PUBLISHED would be a lie)", () => {
    expect(derivePublishStatus(counts({ total: 2, cancelled: 2 }))).toBe(
      "CANCELLED",
    );
  });

  it("a failed target outranks a cancelled one — the creator needs the retry, not the shrug", () => {
    expect(
      derivePublishStatus(counts({ total: 2, failed: 1, cancelled: 1 })),
    ).toBe("FAILED");
  });

  it("no targets in any bucket → FAILED, never a claimed success", () => {
    expect(derivePublishStatus(counts({ total: 0 }))).toBe("FAILED");
  });

  it("takes `total` from the same tally as the buckets, so a target row deleted mid-flight cannot pin a fully-published post at PARTIALLY_PUBLISHED", () => {
    // 3 targets existed when the job started; one ConnectedAccount was deleted
    // mid-flight and cascaded its PostTarget away. The two that remain are live.
    expect(derivePublishStatus(counts({ total: 2, published: 2 }))).toBe(
      "PUBLISHED",
    );
  });
});
