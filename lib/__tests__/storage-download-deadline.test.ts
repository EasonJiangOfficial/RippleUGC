/**
 * downloadToLocalFile honours its deadline MID-BODY.
 *
 * The filmstrip job and the publish-time cover crop copy the source to local
 * disk before ffmpeg runs. The S3 client has no request timeout, so a socket
 * that sends headers and a few bytes and then goes quiet hung the job forever:
 * BullMQ kept renewing its lock, the slot never came back, and the picker said
 * "could not read frames". Same loopback-blackhole shape as
 * storage-abort-deadline.test.ts, but the server ANSWERS and then stalls.
 */
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ endpoint: "" }));
vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return {
    ...actual,
    S3Client: class extends actual.S3Client {
      constructor(config: ConstructorParameters<typeof actual.S3Client>[0]) {
        super({ ...config, endpoint: boundary.endpoint, forcePathStyle: true });
      }
    },
  };
});
import { downloadToLocalFile } from "@/lib/storage";

const sockets = new Set<Socket>();
// Headers, ten bytes of a promised thousand, then silence.
const server = createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": "1000" });
  res.write(Buffer.alloc(10));
});
const dir = mkdtempSync(join(tmpdir(), "dl-deadline-"));

beforeAll(async () => {
  vi.stubEnv("AWS_ACCESS_KEY_ID", "qa-blackhole-access-key");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "qa-blackhole-secret-key");
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("S3_BUCKET_NAME", "ripple-qa");
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing local server address");
  boundary.endpoint = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it("rejects when the body stalls past the deadline, instead of hanging", async () => {
  const started = Date.now();
  await expect(
    downloadToLocalFile("qa/stalled.mp4", join(dir, "source"), AbortSignal.timeout(300)),
  ).rejects.toThrow();
  expect(Date.now() - started).toBeLessThan(3000);
}, 5000);
