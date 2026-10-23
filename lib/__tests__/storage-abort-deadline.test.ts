import { createServer } from "node:http";
import type { Socket } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
const boundary = vi.hoisted(() => ({ endpoint: "", signals: [] as AbortSignal[] }));
vi.mock("@aws-sdk/client-s3", async importOriginal => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-s3")>();
  return { ...actual, S3Client: class extends actual.S3Client {
    constructor(config: ConstructorParameters<typeof actual.S3Client>[0]) { super({ ...config, endpoint: boundary.endpoint }); }
    send(command: any, options?: any): any {
      if (options?.abortSignal) boundary.signals.push(options.abortSignal);
      return super.send(command, options);
    }
  } };
});
import { headObject, deleteStorageObjects } from "@/lib/storage";
const sockets = new Set<Socket>();
const server = createServer((_req, _res) => { /* Controlled loopback blackhole: never respond. */ });
beforeAll(async () => {
  // Self-contained unit fixture: the plain release gate intentionally has no
  // service credentials. All requests are pinned to the loopback blackhole.
  vi.stubEnv("AWS_ACCESS_KEY_ID", "qa-blackhole-access-key");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "qa-blackhole-secret-key");
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("S3_BUCKET_NAME", "ripple-qa");
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing local server address");
  boundary.endpoint = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
});
it.each(["HEAD", "DELETE"])("aborts actual AWS %s HTTP against a silent local endpoint", async method => {
  const controller = new AbortController();
  const signal = controller.signal;
  let receivedAt: number | null = null;
  let abortTimer: ReturnType<typeof setTimeout> | undefined;
  const onRequest = () => {
    receivedAt = Date.now();
    abortTimer = setTimeout(() => controller.abort(), 100);
  };
  server.once("request", onRequest);
  // The fallback bounds a broken fixture; receivedAt below must still prove
  // the actual HTTP request arrived before the tested deadline starts.
  const fallback = setTimeout(() => controller.abort(), 2000);
  try {
    const operation = method === "HEAD" ? headObject("qa/deadline-proof", signal) : deleteStorageObjects(["qa/deadline-proof"], signal);
    await expect(operation).rejects.toMatchObject({ name: "AbortError" });
    expect(receivedAt).not.toBeNull();
    expect(Date.now() - receivedAt!).toBeLessThan(1500);
    expect(signal.aborted).toBe(true);
    expect(boundary.signals).toContain(signal);
  } finally {
    clearTimeout(fallback);
    if (abortTimer) clearTimeout(abortTimer);
    server.off("request", onRequest);
    controller.abort();
  }
});
