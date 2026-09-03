/**
 * Publishing to Instagram caches a compatible re-encode of a video BESIDE the
 * original, at a key nothing in the codebase stores. Every path that destroys
 * a video object therefore has to be able to NAME that sibling, or it bills for
 * it forever: the key is unreachable, so nothing will ever clean it up.
 *
 * The leak was real and ongoing on the production bucket — `DELETE /api/videos`
 * and `DELETE /api/posts/[id]` both deleted `storagePath` and nothing else.
 *
 * These tests pin the two halves that have to agree:
 *   1. the DERIVATION (`instagramCompatPath`) on the awkward real-world keys —
 *      a dot in the filename, and no extension at all, because the rule is
 *      `lastIndexOf(".")` and both shapes exist in the bucket; and
 *   2. the DELETE (`deleteVideoObject`) — original AND sibling, with a missing
 *      sibling staying the normal case rather than a failure.
 *
 * Plus a source guard that the `.compat.mp4` literal exists in exactly ONE
 * place, since two copies of a path convention drifting is what caused this.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const sent = vi.hoisted(() => [] as unknown[]);
const sendImpl = vi.hoisted(() => ({ fn: async (_c: unknown) => undefined as unknown }));

vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    S3Client: class {
      async send(command: unknown) {
        sent.push(command);
        return sendImpl.fn(command);
      }
    },
  };
});

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  sent.length = 0;
  sendImpl.fn = async () => undefined;
  process.env.AWS_ACCESS_KEY_ID = "AKIAIOSFODNN7EXAMPLE";
  process.env.AWS_SECRET_ACCESS_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
  process.env.AWS_REGION = "us-east-1";
  process.env.S3_BUCKET_NAME = "ripple-test-bucket";
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

function deletedKeys(): string[] {
  return sent
    .filter((c) => (c as { constructor: { name: string } }).constructor.name === "DeleteObjectCommand")
    .map((c) => (c as { input: { Key: string } }).input.Key);
}

describe("instagramCompatPath derives the sibling key the transcoder writes", () => {
  it("swaps a normal extension", async () => {
    const { instagramCompatPath } = await import("@/lib/storage");
    expect(instagramCompatPath("user-123/video.mov")).toBe("user-123/video.compat.mp4");
    expect(instagramCompatPath("user-123/video.mp4")).toBe("user-123/video.compat.mp4");
  });

  it("strips only the LAST dot when the filename itself contains dots", async () => {
    const { instagramCompatPath } = await import("@/lib/storage");
    expect(instagramCompatPath("u/2026.08.31 final cut.mov")).toBe(
      "u/2026.08.31 final cut.compat.mp4",
    );
    expect(instagramCompatPath("u/clip.v2.final.MOV")).toBe("u/clip.v2.final.compat.mp4");
  });

  it("appends when the key has NO extension at all", async () => {
    const { instagramCompatPath } = await import("@/lib/storage");
    // Extensionless keys are real: the publish worker has a whole
    // `ensureVideoStoragePathInBucket` branch for repairing them.
    expect(instagramCompatPath("user-123/abcdef")).toBe("user-123/abcdef.compat.mp4");
  });

  it("keeps the object in its own directory, so per-user prefixes stay intact", async () => {
    const { instagramCompatPath } = await import("@/lib/storage");
    const compat = instagramCompatPath("user-abc-123/folder-456/movie.webm");
    expect(compat).toBe("user-abc-123/folder-456/movie.compat.mp4");
    expect(compat.slice(0, compat.lastIndexOf("/"))).toBe("user-abc-123/folder-456");
  });

  it("is the SAME key the transcoder caches to", async () => {
    // The transcoder's own suite pins "user-123/video.compat.mp4" for
    // "user-123/video.mov"; this asserts the shared helper agrees, so the
    // delete paths cannot name a key the writer never wrote.
    const { instagramCompatPath } = await import("@/lib/storage");
    expect(instagramCompatPath("user-123/video.mov")).toBe("user-123/video.compat.mp4");
    expect(instagramCompatPath("user-123/master.mkv")).toBe("user-123/master.compat.mp4");
  });
});

describe("deleteVideoObject removes the original AND the compat sibling", () => {
  it("issues both deletes, in that order", async () => {
    const { deleteVideoObject } = await import("@/lib/storage");
    await deleteVideoObject("user-1/clip.mov");
    expect(deletedKeys()).toEqual(["user-1/clip.mov", "user-1/clip.compat.mp4"]);
  });

  it("a MISSING sibling is the normal case, not a failure", async () => {
    // Most videos were never published to Instagram, so most have no sibling.
    // S3 answers DeleteObject on an absent key with a 204, but even a client
    // that surfaced a 404 must not turn a good delete into a thrown error.
    const { deleteVideoObject } = await import("@/lib/storage");
    sendImpl.fn = async (command: unknown) => {
      const key = (command as { input: { Key: string } }).input.Key;
      if (key.endsWith(".compat.mp4")) {
        throw Object.assign(new Error("NoSuchKey"), {
          name: "NoSuchKey",
          $metadata: { httpStatusCode: 404 },
        });
      }
      return undefined;
    };
    await expect(deleteVideoObject("user-1/clip.mov")).resolves.toBeUndefined();
    expect(deletedKeys()).toContain("user-1/clip.mov");
  });

  it("a sibling failure never aborts the original's deletion", async () => {
    const { deleteVideoObject } = await import("@/lib/storage");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    sendImpl.fn = async (command: unknown) => {
      const key = (command as { input: { Key: string } }).input.Key;
      if (key.endsWith(".compat.mp4")) throw new Error("S3 unavailable");
      return undefined;
    };
    await expect(deleteVideoObject("user-1/clip.mov")).resolves.toBeUndefined();
    expect(deletedKeys()).toEqual(["user-1/clip.mov", "user-1/clip.compat.mp4"]);
  });

  it("the ORIGINAL's failure still throws — callers abort their DB delete on it", async () => {
    const { deleteVideoObject } = await import("@/lib/storage");
    sendImpl.fn = async (command: unknown) => {
      const key = (command as { input: { Key: string } }).input.Key;
      if (!key.endsWith(".compat.mp4")) throw new Error("S3 unavailable");
      return undefined;
    };
    await expect(deleteVideoObject("user-1/clip.mov")).rejects.toThrow("S3 unavailable");
    // And it must NOT have gone on to touch the sibling after aborting.
    expect(deletedKeys()).toEqual(["user-1/clip.mov"]);
  });
});

describe("the .compat.mp4 convention has exactly one home", () => {
  const ROOT = join(__dirname, "..", "..");
  const SKIP = new Set([
    "node_modules", ".next", ".git", "dist", "build", "coverage", ".claude", ".vercel",
  ]);
  /** The suffix is a naming convention; a second copy of it is free to drift. */
  const ALLOWED = new Set(["lib/storage.ts"]);

  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      if (SKIP.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
    }
    return out;
  }

  it("no non-test source file outside lib/storage.ts hard-codes the suffix", () => {
    const offenders = walk(ROOT)
      .filter((f) => readFileSync(f, "utf8").includes('".compat.mp4"'))
      .map((f) => f.slice(ROOT.length + 1))
      .filter((f) => !ALLOWED.has(f));
    expect(offenders).toEqual([]);
  });

  it("the delete paths for a Video row route through deleteVideoObject", () => {
    for (const file of ["app/api/videos/route.ts", "app/api/posts/[id]/route.ts"]) {
      const src = readFileSync(join(ROOT, file), "utf8");
      expect(src).toContain("deleteVideoObject(");
    }
  });
});
