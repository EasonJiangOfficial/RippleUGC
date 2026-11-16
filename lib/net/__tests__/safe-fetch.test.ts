import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { checkUrl, isBlockedAddress, safeFetch, SafeFetchError, type LookupFn } from "../safe-fetch";

type Reply = { status?: number; headers?: Record<string, string>; chunks?: Buffer[]; hang?: boolean };
/** A fake https.request: records the options, calls the pinned lookup the way node does, then replies. */
function fakeRequest(replies: Record<string, Reply>) {
  const calls: Array<{ host: string; path: string; pinned: unknown }> = [];
  const request = vi.fn((options: { host: string; path: string; lookup: (h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) => void }) => {
    const req = Object.assign(new EventEmitter(), {
      destroy: vi.fn(),
      end: () => {
        options.lookup(options.host, { all: true }, (_err: unknown, pinned: unknown) => calls.push({ host: options.host, path: options.path, pinned }));
        const reply = replies[`${options.host}${options.path}`];
        if (!reply || reply.hang) return;
        setImmediate(() => {
          const res = Object.assign(new PassThrough(), { statusCode: reply.status ?? 200, headers: reply.headers ?? {}, complete: true });
          req.emit("response", res);
          for (const chunk of reply.chunks ?? []) res.write(chunk);
          res.end();
        });
      },
    });
    return req;
  });
  return { request: request as never, calls };
}
const publicDns: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
const opts = (extra = {}) => ({ maxBytes: 1024, lookup: publicDns, ...extra });

describe("checkUrl and address rules", () => {
  it.each([
    "http://example.com/a", "https://user:pw@example.com/a", "https://example.com:8443/a",
    "https://localhost/a", "https://app.localhost/a",
  ])("refuses %s", url => {
    expect(() => checkUrl(url)).toThrow(SafeFetchError);
  });
  it.each(["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "::ffff:127.0.0.1", "ff02::1"])("blocks %s", address => {
    expect(isBlockedAddress(address)).toBe(true);
  });
  it.each(["93.184.216.34", "8.8.8.8", "2606:4700::6810:84e5"])("allows public %s", address => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe("safeFetch", () => {
  it.each([
    "http://example.com/v.mp4", "https://localhost/v.mp4", "https://10.0.0.5/v.mp4", "https://172.16.4.4/v.mp4",
    "https://192.168.0.10/v.mp4", "https://127.0.0.1/v.mp4", "https://169.254.169.254/latest/meta-data", "https://[::1]/v.mp4",
    "https://[fc00::1]/v.mp4", "https://2130706433/v.mp4",
  ])("refuses %s before any request", async url => {
    const { request } = fakeRequest({});
    await expect(safeFetch(url, opts({ request }))).rejects.toMatchObject({ code: "blocked", message: "That address is not allowed" });
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses a hostname that resolves to a private address", async () => {
    const { request } = fakeRequest({});
    const lookup: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.7", family: 4 }];
    await expect(safeFetch("https://files.example.com/v.mp4", opts({ request, lookup }))).rejects.toMatchObject({ code: "blocked" });
    expect(request).not.toHaveBeenCalled();
  });

  it("accepts a public address and pins the socket to the checked address", async () => {
    const { request, calls } = fakeRequest({ "files.example.com/v.mp4?x=1": { chunks: [Buffer.from("abc")], headers: { "content-type": "video/mp4" } } });
    const result = await safeFetch("https://files.example.com/v.mp4?x=1", opts({ request }));
    expect(result.status).toBe(200);
    expect(result.body.toString()).toBe("abc");
    expect(calls).toEqual([{ host: "files.example.com", path: "/v.mp4?x=1", pinned: [{ address: "93.184.216.34", family: 4 }] }]);
  });

  it("re-checks every redirect hop and refuses a redirect to a private address", async () => {
    const { request } = fakeRequest({ "files.example.com/a": { status: 302, headers: { location: "https://internal.example.com/b" } } });
    const lookup: LookupFn = async host => host === "internal.example.com" ? [{ address: "192.168.1.20", family: 4 }] : [{ address: "93.184.216.34", family: 4 }];
    await expect(safeFetch("https://files.example.com/a", opts({ request, lookup }))).rejects.toMatchObject({ code: "blocked" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect to http and a redirect to a literal metadata address", async () => {
    for (const location of ["http://files.example.com/b", "https://169.254.169.254/"]) {
      const { request } = fakeRequest({ "files.example.com/a": { status: 301, headers: { location } } });
      await expect(safeFetch("https://files.example.com/a", opts({ request }))).rejects.toMatchObject({ code: "blocked" });
    }
  });

  it("follows at most 3 redirects", async () => {
    const replies: Record<string, Reply> = {};
    for (let i = 0; i < 5; i++) replies[`files.example.com/${i}`] = { status: 302, headers: { location: `/${i + 1}` } };
    const { request } = fakeRequest(replies);
    await expect(safeFetch("https://files.example.com/0", opts({ request }))).rejects.toMatchObject({ code: "too_many_redirects" });
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("enforces the size cap on the stream when Content-Length is absent", async () => {
    const { request } = fakeRequest({ "files.example.com/big": { chunks: [Buffer.alloc(600), Buffer.alloc(600)] } });
    await expect(safeFetch("https://files.example.com/big", opts({ request }))).rejects.toMatchObject({ code: "too_large", message: "Over 500 MB" });
  });

  it("refuses an oversized Content-Length before reading", async () => {
    const { request } = fakeRequest({ "files.example.com/big": { headers: { "content-length": "5000" }, chunks: [Buffer.alloc(10)] } });
    await expect(safeFetch("https://files.example.com/big", opts({ request }))).rejects.toMatchObject({ code: "too_large" });
  });

  it("enforces the connect timeout", async () => {
    const { request } = fakeRequest({ "files.example.com/slow": { hang: true } });
    await expect(safeFetch("https://files.example.com/slow", opts({ request, connectTimeoutMs: 20 }))).rejects.toMatchObject({ code: "timeout", message: "Download timed out" });
  });

  it("enforces the total timeout", async () => {
    const { request } = fakeRequest({ "files.example.com/slow": { hang: true } });
    await expect(safeFetch("https://files.example.com/slow", opts({ request, totalTimeoutMs: 20 }))).rejects.toMatchObject({ code: "timeout" });
  });
});
