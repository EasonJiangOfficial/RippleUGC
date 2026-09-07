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
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing local server address");
  boundary.endpoint = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>(resolve => server.close(() => resolve()));
});
it.each(["HEAD", "DELETE"])("aborts actual AWS %s HTTP against a silent local endpoint", async method => {
  const signal = AbortSignal.timeout(100);
  const started = Date.now();
  const operation = method === "HEAD" ? headObject("qa/deadline-proof", signal) : deleteStorageObjects(["qa/deadline-proof"], signal);
  await expect(operation).rejects.toThrow();
  expect(Date.now() - started).toBeLessThan(1500);
  expect(signal.aborted).toBe(true);
  expect(boundary.signals).toContain(signal);
});
