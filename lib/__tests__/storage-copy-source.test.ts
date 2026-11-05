/**
 * `copyStorageObject` URL-encodes `x-amz-copy-source`.
 *
 * S3 requires the copy source URL-encoded and the AWS SDK v3 sends it as given.
 * Unencoded, a key with a space or a non-ASCII character (a Drive-imported
 * filename) failed the copy every time. Each key segment is percent-encoded and
 * the `/` separators are kept, so a plain key is unchanged for every caller
 * (the member-video clip copy, ensureVideoStoragePathInBucket, batch-edit-assign).
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as { name: string; input: Record<string, unknown> }[]);
vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    S3Client: class {
      async send(cmd: { constructor: { name: string }; input: Record<string, unknown> }) {
        sent.push({ name: cmd.constructor.name, input: cmd.input });
        return {};
      }
    },
  };
});
import { copySourceFor, copyStorageObject, ensureVideoStoragePathInBucket } from "@/lib/storage";

beforeAll(() => {
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test-access-key");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test-secret-key");
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("S3_BUCKET_NAME", "ripple-qa");
  vi.stubEnv("S3_ENDPOINT", "");
});
afterAll(() => vi.unstubAllEnvs());

it("a key with spaces and unicode is percent-encoded per segment, the slashes kept", async () => {
  const key = "videos/user 1/Clíp ünï 🎬 (final).mp4";
  expect(copySourceFor("ripple-qa", key)).toBe(
    "ripple-qa/videos/user%201/Cl%C3%ADp%20%C3%BCn%C3%AF%20%F0%9F%8E%AC%20(final).mp4",
  );
  sent.length = 0;
  await copyStorageObject(key, "inspiration/videos/PLATFORM_POST/pp-1.mp4");
  expect(sent).toEqual([
    {
      name: "CopyObjectCommand",
      input: {
        Bucket: "ripple-qa",
        CopySource: "ripple-qa/videos/user%201/Cl%C3%ADp%20%C3%BCn%C3%AF%20%F0%9F%8E%AC%20(final).mp4",
        // The SDK encodes Key itself; it is passed raw.
        Key: "inspiration/videos/PLATFORM_POST/pp-1.mp4",
      },
    },
  ]);
  // Decoding gives the exact key back.
  expect(decodeURIComponent(copySourceFor("b", key).slice(2))).toBe(key);
});

it("a plain key is byte-identical to before, so existing callers are unchanged", async () => {
  expect(copySourceFor("ripple-qa", "videos/abc123/clip-1_final.mp4")).toBe("ripple-qa/videos/abc123/clip-1_final.mp4");
  sent.length = 0;
  // ensureVideoStoragePathInBucket's copy goes through the same encoder.
  await ensureVideoStoragePathInBucket("videos/abc 1/no-ext", "video/mp4");
  const copy = sent.find((c) => c.name === "CopyObjectCommand");
  expect(copy?.input.CopySource).toBe("ripple-qa/videos/abc%201/no-ext");
});
