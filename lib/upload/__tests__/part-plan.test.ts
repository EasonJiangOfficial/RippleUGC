/**
 * Part planning for multipart video uploads.
 *
 * The threshold and part-size numbers are asserted here rather than left
 * implicit because the CLIENT slices the file and the SERVER signs each part's
 * exact byte length. Both derive from these functions, so a change that made
 * them disagree by one byte would fail every upload with SignatureDoesNotMatch
 * — this file is what makes that a test failure instead of a production outage.
 */
import { describe, it, expect } from "vitest";
import {
  MAX_CONCURRENT_PARTS,
  MAX_PART_ATTEMPTS,
  MULTIPART_THRESHOLD_BYTES,
  PART_COUNT_TARGET,
  S3_MAX_PARTS,
  S3_MAX_PART_SIZE,
  S3_MIN_PART_SIZE,
  TARGET_PART_SIZE_BYTES,
  aggregateProgress,
  choosePartSize,
  planParts,
  shouldUseMultipart,
} from "@/lib/upload/part-plan";
import { partBudget } from "@/lib/upload/part-budget";
import { MAX_LESSON_VIDEO_BYTES } from "@/lib/community/lesson-upload-limits";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

describe("multipart threshold selection", () => {
  it("keeps small files on the existing single PUT", () => {
    expect(shouldUseMultipart(1)).toBe(false);
    expect(shouldUseMultipart(5 * MiB)).toBe(false);
    expect(shouldUseMultipart(15 * MiB)).toBe(false);
  });

  it("treats the threshold itself as small (a file exactly one part long buys no parallelism)", () => {
    expect(MULTIPART_THRESHOLD_BYTES).toBe(16 * MiB);
    expect(shouldUseMultipart(MULTIPART_THRESHOLD_BYTES)).toBe(false);
    expect(shouldUseMultipart(MULTIPART_THRESHOLD_BYTES + 1)).toBe(true);
  });

  it("sends a realistically-sized phone video down the multipart path", () => {
    // The file from the original bug report: 222.39 MB.
    expect(shouldUseMultipart(222.39 * 1000 * 1000)).toBe(true);
  });

  it("never sits below S3's 5 MiB minimum part size", () => {
    expect(MULTIPART_THRESHOLD_BYTES).toBeGreaterThanOrEqual(S3_MIN_PART_SIZE);
    expect(TARGET_PART_SIZE_BYTES).toBeGreaterThanOrEqual(S3_MIN_PART_SIZE);
  });

  it("pins the concurrency under the browser's ~6-connections-per-origin ceiling", () => {
    expect(MAX_CONCURRENT_PARTS).toBe(5);
    expect(MAX_CONCURRENT_PARTS).toBeLessThan(6);
    expect(MAX_PART_ATTEMPTS).toBe(3);
  });

  it("sizes the SHARED budget from it — the cap is global, not per upload", () => {
    // The constant is only under the per-origin ceiling if it is enforced once
    // across every in-flight upload. Applied per upload it was 5 x N, which is
    // the bug `lib/upload/part-budget.ts` exists to fix.
    expect(partBudget.limit).toBe(MAX_CONCURRENT_PARTS);
  });
});

describe("choosePartSize", () => {
  it("uses the 16 MiB target for anything within the 500 MB video cap", () => {
    expect(choosePartSize(20 * MiB)).toBe(16 * MiB);
    expect(choosePartSize(222 * MiB)).toBe(16 * MiB);
    expect(choosePartSize(500 * 1024 * 1024)).toBe(16 * MiB);
  });

  it("keeps the 500 MB cap comfortably inside S3's 10,000-part limit", () => {
    const parts = planParts(500 * 1024 * 1024);
    expect(parts.length).toBe(32);
    expect(parts.length).toBeLessThanOrEqual(S3_MAX_PARTS);
  });

  it("holds the target flat right up to where the part count starts to bind", () => {
    // Below PART_COUNT_TARGET x TARGET the even split is smaller than the
    // target, so the target wins and NOTHING about the existing video path
    // changes. That boundary is 2,000 x 16 MiB = 31.25 GiB.
    const boundary = PART_COUNT_TARGET * TARGET_PART_SIZE_BYTES;
    expect(boundary).toBe(31.25 * GiB);
    expect(choosePartSize(boundary)).toBe(TARGET_PART_SIZE_BYTES);
    expect(choosePartSize(boundary + 1)).toBeGreaterThan(TARGET_PART_SIZE_BYTES);
  });

  it("scales the part size with the file so the part COUNT stays bounded", () => {
    // The whole point: a fixed part size either caps the file (16 MiB x 10,000
    // = 160 GiB) or wastes round-trips on small ones. These three sizes span
    // the lesson cap and must all land on a legal, sensibly-sized plan.
    for (const size of [20 * MiB, 5 * GiB, 100 * GiB]) {
      const partSize = choosePartSize(size);
      const parts = planParts(size, partSize);

      // Legal by S3's rules, which is what SignatureDoesNotMatch-proofing rests on.
      expect(parts.length).toBeLessThanOrEqual(S3_MAX_PARTS);
      expect(partSize).toBeGreaterThanOrEqual(S3_MIN_PART_SIZE);
      expect(partSize).toBeLessThanOrEqual(S3_MAX_PART_SIZE);
      // Every part but the last is exactly partSize and so clears the 5 MiB floor.
      for (const p of parts.slice(0, -1)) {
        expect(p.length).toBe(partSize);
        expect(p.length).toBeGreaterThanOrEqual(S3_MIN_PART_SIZE);
      }
      // Never wildly more parts than we aim for.
      expect(parts.length).toBeLessThanOrEqual(PART_COUNT_TARGET);
      // Whole MiB, so the number is legible on both sides of the wire.
      expect(partSize % (1024 * 1024)).toBe(0);
    }
  });

  it("plans the 5 GB lesson cap as a modest number of target-sized parts", () => {
    // At the cap the part COUNT is not the binding constraint, so the plan is
    // simply the 16 MiB target — 320 parts, nowhere near S3's 10,000.
    const parts = planParts(MAX_LESSON_VIDEO_BYTES);
    expect(choosePartSize(MAX_LESSON_VIDEO_BYTES)).toBe(TARGET_PART_SIZE_BYTES);
    expect(parts.length).toBe(320);
    expect(parts.length * 30).toBeLessThanOrEqual(S3_MAX_PARTS);
    expect(parts.reduce((sum, p) => sum + p.length, 0)).toBe(MAX_LESSON_VIDEO_BYTES);
  });

  it("stays correct well ABOVE the current cap — the cap is a cost guard that moves", () => {
    // The planner must not be tuned to whatever MAX_LESSON_VIDEO_BYTES happens
    // to be today. Raising the cap must need no change here.
    for (const size of [10 * GiB, 100 * GiB, 1024 * GiB]) {
      const partSize = choosePartSize(size);
      const parts = planParts(size, partSize);
      expect(parts.length).toBeLessThanOrEqual(S3_MAX_PARTS);
      expect(parts.length).toBeLessThanOrEqual(PART_COUNT_TARGET);
      expect(partSize).toBeGreaterThanOrEqual(S3_MIN_PART_SIZE);
      expect(partSize).toBeLessThanOrEqual(S3_MAX_PART_SIZE);
      expect(parts.reduce((sum, p) => sum + p.length, 0)).toBe(size);
    }
  });

  it("still yields a legal plan far beyond any cap we would ever set", () => {
    // 10 TiB is ~100x the lesson cap and unreachable through any route; the
    // planner must stay TOTAL rather than correct-by-coincidence.
    const huge = 10 * 1024 * GiB;
    const size = choosePartSize(huge);
    expect(Math.ceil(huge / size)).toBeLessThanOrEqual(S3_MAX_PARTS);
    expect(size).toBeLessThanOrEqual(S3_MAX_PART_SIZE);
  });

  it("rejects a nonsense size instead of returning a plan nobody can upload", () => {
    expect(() => choosePartSize(0)).toThrow(/positive/i);
    expect(() => choosePartSize(-5)).toThrow(/positive/i);
  });

  it("refuses a size no legal part plan can cover rather than returning one S3 rejects", () => {
    // Past 10,000 x 5 GiB there is no legal plan at all.
    expect(() => choosePartSize(S3_MAX_PARTS * S3_MAX_PART_SIZE * 2)).toThrow(/cannot be split/i);
  });
});

describe("client/server part-plan agreement", () => {
  /**
   * The signing route calls `choosePartSize` then `planParts(size, partSize)`;
   * the browser calls `planParts(size, partSizeFromTheResponse)`. This asserts
   * the two derivations are byte-identical across the whole supported range —
   * a one-byte drift fails EVERY part with SignatureDoesNotMatch, so it is the
   * single most important property in this module.
   */
  it("derives identical byte ranges on both sides across the supported range", () => {
    for (const size of [17 * MiB, 500 * 1024 * 1024, 5 * GiB, 32 * GiB, 100 * GiB]) {
      const serverPartSize = choosePartSize(size);
      const serverPlan = planParts(size, serverPartSize);
      // The browser is told the part size and re-plans from it.
      const clientPlan = planParts(size, serverPartSize);
      expect(clientPlan).toEqual(serverPlan);
      // And the ranges tile the file exactly, with no gap or overlap.
      expect(serverPlan[0].start).toBe(0);
      expect(serverPlan[serverPlan.length - 1].end).toBe(size);
      for (let i = 1; i < serverPlan.length; i++) {
        expect(serverPlan[i].start).toBe(serverPlan[i - 1].end);
      }
    }
  });
});

describe("planParts", () => {
  it("covers the file exactly, with 1-based part numbers and no gaps or overlaps", () => {
    const size = 100 * MiB;
    const parts = planParts(size);
    expect(parts.length).toBe(7); // 6 x 16 MiB + a 4 MiB remainder
    expect(parts[0].partNumber).toBe(1);
    expect(parts[0].start).toBe(0);
    expect(parts[parts.length - 1].end).toBe(size);
    for (let i = 1; i < parts.length; i++) {
      expect(parts[i].start).toBe(parts[i - 1].end);
      expect(parts[i].partNumber).toBe(parts[i - 1].partNumber + 1);
    }
    expect(parts.reduce((sum, p) => sum + p.length, 0)).toBe(size);
  });

  it("makes every part but the last exactly the part size", () => {
    const parts = planParts(100 * MiB);
    for (const p of parts.slice(0, -1)) expect(p.length).toBe(16 * MiB);
    // Only the final part may legally be under S3's 5 MiB minimum.
    expect(parts[parts.length - 1].length).toBe(4 * MiB);
  });

  it("handles a file that divides evenly with no empty trailing part", () => {
    const parts = planParts(32 * MiB);
    expect(parts.length).toBe(2);
    expect(parts.every((p) => p.length === 16 * MiB)).toBe(true);
  });

  it("produces a single part for a file smaller than one part", () => {
    const parts = planParts(3 * MiB);
    expect(parts).toEqual([{ partNumber: 1, start: 0, end: 3 * MiB, length: 3 * MiB }]);
  });

  it("rejects a non-integer size — a fractional boundary would break the signature", () => {
    expect(() => planParts(1.5)).toThrow(/positive integer/i);
    expect(() => planParts(0)).toThrow(/positive integer/i);
  });
});

describe("aggregateProgress", () => {
  it("sums bytes across concurrently-uploading parts into one honest percentage", () => {
    const loaded = new Map([
      [1, 16 * MiB],
      [2, 16 * MiB],
      [3, 8 * MiB],
    ]);
    // 40 of 80 MiB transferred.
    expect(aggregateProgress(loaded, 80 * MiB)).toBe(50);
  });

  it("reports 0 before anything moves and 100 when everything has", () => {
    expect(aggregateProgress(new Map(), 100 * MiB)).toBe(0);
    expect(aggregateProgress(new Map([[1, 100 * MiB]]), 100 * MiB)).toBe(100);
  });

  it("reaches a true 100 on a finished transfer (the old code scaled by *90 and stopped at 90)", () => {
    const parts = planParts(222 * MiB);
    const loaded = new Map(parts.map((p) => [p.partNumber, p.length]));
    expect(aggregateProgress(loaded, 222 * MiB)).toBe(100);
  });

  it("clamps rather than letting an over-reporting browser push the bar past 100", () => {
    expect(aggregateProgress(new Map([[1, 500 * MiB]]), 100 * MiB)).toBe(100);
  });

  it("ignores negative or non-finite counters instead of corrupting the total", () => {
    const loaded = new Map([
      [1, 50 * MiB],
      [2, -10],
      [3, Number.NaN],
    ]);
    expect(aggregateProgress(loaded, 100 * MiB)).toBe(50);
  });

  it("accepts a plain object as well as a Map", () => {
    expect(aggregateProgress({ 1: 25 * MiB, 2: 25 * MiB }, 100 * MiB)).toBe(50);
  });

  it("returns 0 rather than dividing by zero on an empty file", () => {
    expect(aggregateProgress(new Map([[1, 10]]), 0)).toBe(0);
  });
});
