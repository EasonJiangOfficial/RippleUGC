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
  S3_MAX_PARTS,
  S3_MIN_PART_SIZE,
  TARGET_PART_SIZE_BYTES,
  aggregateProgress,
  choosePartSize,
  planParts,
  shouldUseMultipart,
} from "@/lib/upload/part-plan";

const MiB = 1024 * 1024;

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
});

describe("choosePartSize", () => {
  it("uses the 16 MiB target for anything within the 500 MB upload cap", () => {
    expect(choosePartSize(20 * MiB)).toBe(16 * MiB);
    expect(choosePartSize(222 * MiB)).toBe(16 * MiB);
    expect(choosePartSize(500 * 1024 * 1024)).toBe(16 * MiB);
  });

  it("keeps the 500 MB cap comfortably inside S3's 10,000-part limit", () => {
    const parts = planParts(500 * 1024 * 1024);
    expect(parts.length).toBe(32);
    expect(parts.length).toBeLessThanOrEqual(S3_MAX_PARTS);
  });

  it("doubles the part size rather than minting an illegal plan if the cap ever rises", () => {
    // Beyond 10,000 x 16 MiB the target would exceed S3's part limit.
    const huge = S3_MAX_PARTS * 16 * MiB + 1;
    const size = choosePartSize(huge);
    expect(size).toBe(32 * MiB);
    expect(Math.ceil(huge / size)).toBeLessThanOrEqual(S3_MAX_PARTS);
  });

  it("rejects a nonsense size instead of returning a plan nobody can upload", () => {
    expect(() => choosePartSize(0)).toThrow(/positive/i);
    expect(() => choosePartSize(-5)).toThrow(/positive/i);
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
