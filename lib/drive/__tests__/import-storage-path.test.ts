/**
 * Inc 8 re-gate #2 finding 3 — drive-watch storagePath must be collision-proof
 * BY CONSTRUCTION.
 *
 * The worker PutObjects to S3 BEFORE prisma.video.create, so a generated key
 * that equals an existing Video.storagePath overwrites that Video's object
 * before the @unique P2002 can fire — no error handling can undo the
 * overwrite. The only fix is a key that cannot collide: these tests pin that
 * two generations NEVER coincide, even for byte-identical inputs in the same
 * millisecond (the exact scenario the old `${userId}/${Date.now()}-${name}`
 * shape lost).
 */
import { describe, it, expect } from "vitest";
import { buildDriveImportStoragePath } from "@/lib/drive/import-storage-path";

const USER = "user-1";
const FILE = "RUGC-AB12CD final cut.mp4";
const MS = 1751980800000; // frozen clock: identical for every call

describe("buildDriveImportStoragePath — unique by construction", () => {
  it("two calls with IDENTICAL inputs (same user, filename, same millisecond) emit DIFFERENT keys", () => {
    const a = buildDriveImportStoragePath(USER, FILE, "video/mp4", MS);
    const b = buildDriveImportStoragePath(USER, FILE, "video/mp4", MS);
    expect(a).not.toBe(b);
  });

  it("many identical-input generations are all distinct (overwrite impossible by construction)", () => {
    const keys = new Set(
      Array.from({ length: 500 }, () =>
        buildDriveImportStoragePath(USER, FILE, "video/mp4", MS),
      ),
    );
    expect(keys.size).toBe(500);
  });

  it("keys stay user-scoped and keep the original filename (extension preserved, no double suffix)", () => {
    const key = buildDriveImportStoragePath(USER, FILE, "video/mp4", MS);
    expect(key.startsWith(`${USER}/`)).toBe(true);
    expect(key.endsWith(FILE)).toBe(true); // ends with the original name incl. .mp4
    expect(key).toContain(`${MS}-`);
    // The uuid component sits between the ms and the filename.
    expect(key).toMatch(
      new RegExp(
        `^${USER}/${MS}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-`,
      ),
    );
  });

  it("appends a video extension when the Drive filename has none (ensureVideoStoragePath semantics kept)", () => {
    const mov = buildDriveImportStoragePath(USER, "no extension clip", "video/quicktime", MS);
    expect(mov.endsWith(".mov")).toBe(true);
    const fallback = buildDriveImportStoragePath(USER, "no extension clip", null, MS);
    expect(fallback.endsWith(".mp4")).toBe(true);
  });

  it("defaults nowMs to the current clock when not injected", () => {
    const before = Date.now();
    const key = buildDriveImportStoragePath(USER, FILE, "video/mp4");
    const after = Date.now();
    const ms = Number(key.slice(USER.length + 1).split("-")[0]);
    expect(ms).toBeGreaterThanOrEqual(before);
    expect(ms).toBeLessThanOrEqual(after);
  });
});
