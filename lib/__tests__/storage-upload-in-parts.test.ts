/**
 * uploadLocalFileInParts (the video-import worker's upload): memory is bounded
 * by one 16 MiB part, never the whole file, and a failed multipart upload is
 * aborted. Measured before this helper existed: a streamed single PUT grew
 * process buffers by ~173 MB for a 300 MB file against the QA MinIO.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ commands: [] as Array<{ name: string; input: Record<string, unknown> }>, failPart: 0 }));
vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    S3Client: class {
      async send(command: { constructor: { name: string }; input: Record<string, unknown> }) {
        sent.commands.push({ name: command.constructor.name, input: command.input });
        if (command.constructor.name === "CreateMultipartUploadCommand") return { UploadId: "up-1" };
        if (command.constructor.name === "UploadPartCommand") {
          if (command.input.PartNumber === sent.failPart) throw new Error("part failed");
          return { ETag: `"etag-${command.input.PartNumber}"` };
        }
        return {};
      }
    },
  };
});
import { BOUNDED_UPLOAD_PART_BYTES, uploadLocalFileInParts } from "@/lib/storage";

const dir = mkdtempSync(join(tmpdir(), "upload-parts-"));
afterAll(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); });
beforeEach(() => {
  sent.commands = [];
  sent.failPart = 0;
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test-key");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test-secret");
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("S3_BUCKET_NAME", "ripple-qa");
});
const file = (bytes: number) => { const p = join(dir, `f${bytes}`); writeFileSync(p, Buffer.alloc(bytes, 3)); return p; };

it("sends a small file as one PUT", async () => {
  await uploadLocalFileInParts("u/v.mp4", file(1000), "video/mp4");
  expect(sent.commands.map(c => c.name)).toEqual(["PutObjectCommand"]);
  expect((sent.commands[0].input.Body as Buffer).length).toBe(1000);
  expect(sent.commands[0].input.ContentType).toBe("video/mp4");
});

it("sends a large file in parts of at most 16 MiB and completes them in order", async () => {
  const size = BOUNDED_UPLOAD_PART_BYTES * 2 + 123;
  await uploadLocalFileInParts("u/v.mp4", file(size), "video/mp4");
  expect(sent.commands.map(c => c.name)).toEqual(["CreateMultipartUploadCommand", "UploadPartCommand", "UploadPartCommand", "UploadPartCommand", "CompleteMultipartUploadCommand"]);
  const parts = sent.commands.filter(c => c.name === "UploadPartCommand");
  expect(parts.map(p => (p.input.Body as Buffer).length)).toEqual([BOUNDED_UPLOAD_PART_BYTES, BOUNDED_UPLOAD_PART_BYTES, 123]);
  expect(parts.map(p => p.input.PartNumber)).toEqual([1, 2, 3]);
});

it("aborts the multipart upload when a part fails", async () => {
  sent.failPart = 2;
  await expect(uploadLocalFileInParts("u/v.mp4", file(BOUNDED_UPLOAD_PART_BYTES * 2 + 1), "video/mp4")).rejects.toThrow("part failed");
  expect(sent.commands.map(c => c.name)).toContain("AbortMultipartUploadCommand");
  expect(sent.commands.map(c => c.name)).not.toContain("CompleteMultipartUploadCommand");
});
