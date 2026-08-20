import { describe, it, expect } from "vitest";
import { isDriveFileDedupeViolation } from "@/lib/drive/ready-import";

describe("isDriveFileDedupeViolation", () => {
  it("isDriveFileDedupeViolation is TRUE only for the (userId, driveFileId) P2002", () => {
    // Column-array shape (both orders), and the index-name shape.
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: ["userId", "driveFileId"] } }),
    ).toBe(true);
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: ["driveFileId", "userId"] } }),
    ).toBe(true);
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: "Video_userId_driveFileId_key" } }),
    ).toBe(true);
  });
  it("isDriveFileDedupeViolation is FALSE for a storagePath P2002 (must not delete an existing object)", () => {
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: ["storagePath"] } }),
    ).toBe(false);
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: "Video_storagePath_key" } }),
    ).toBe(false);
  });
  it("isDriveFileDedupeViolation fails closed on a bare/unknown P2002 and non-P2002 errors", () => {
    expect(isDriveFileDedupeViolation({ code: "P2002" })).toBe(false); // no meta.target → cannot confirm
    expect(isDriveFileDedupeViolation({ code: "P2002", meta: {} })).toBe(false);
    expect(isDriveFileDedupeViolation({ code: "P2002", meta: { target: ["userId"] } })).toBe(false); // partial
    expect(isDriveFileDedupeViolation({ code: "P2025" })).toBe(false);
    expect(isDriveFileDedupeViolation(null)).toBe(false);
  });
});
