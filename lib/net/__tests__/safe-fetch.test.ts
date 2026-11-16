import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { checkUrl, HEAD_BYTES, isBlockedAddress, safeFetch, SafeFetchError, type LookupFn } from "../safe-fetch";

type Reply = { status?: number; headers?: Record<string, string>; chunks?: Buffer[]; hang?: boolean };
type FakeRes = PassThrough & { statusCode: number };
/** A fake https.request: records the options, calls the pinned lookup the way node does, then replies. */
function fakeRequest(replies: Record<string, Reply>) {
  const calls: Array<{ host: string; path: string; pinned: unknown }> = [];
  const responses: FakeRes[] = [];
  const requests: Array<{ destroy: ReturnType<typeof vi.fn> }> = [];
  const request = vi.fn((options: { host: string; path: string; lookup: (h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) => void }) => {
    const req = Object.assign(new EventEmitter(), {
      destroy: vi.fn(),
      end: () => {
        options.lookup(options.host, { all: true }, (_err: unknown, pinned: unknown) => calls.push({ host: options.host, path: options.path, pinned }));
        const reply = replies[`${options.host}${options.path}`];
        if (!reply || reply.hang) return;
        setImmediate(() => {
          const res = Object.assign(new PassThrough(), { statusCode: reply.status ?? 200, headers: reply.headers ?? {}, complete: true }) as FakeRes;
          responses.push(res);
          req.emit("response", res);
          if (res.destroyed) return;
          for (const chunk of reply.chunks ?? []) if (!res.destroyed) res.write(chunk);
          if (!res.destroyed) res.end();
        });
      },
    });
    requests.push(req);
    return req;
  });
  return { request: request as never, calls, responses, requests };
}
const dir = mkdtempSync(path.join(os.tmpdir(), "safe-fetch-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = () => path.join(dir, `f${n++}`);
const publicDns: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
const opts = (extra = {}) => ({ file: file(), maxBytes: 1024, lookup: publicDns, ...extra });

describe("checkUrl and address rules", () => {
  it.each([
    "http://example.com/a", "https://user:pw@example.com/a", "https://example.com:8443/a",
    "https://localhost/a", "https://app.localhost/a",
  ])("refuses %s", url => {
    expect(() => checkUrl(url)).toThrow(SafeFetchError);
  });
  it.each(["10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "::ffff:127.0.0.1", "ff02::1",
    // IPv4-compatible, NAT64 local-use, site-local, SIIT
    "::7f00:1", "::a00:1", "64:ff9b:1::a00:1", "fec0::1", "::ffff:0:7f00:1"])("blocks %s", address => {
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
    "https://[fc00::1]/v.mp4", "https://2130706433/v.mp4", "https://[::7f00:1]/v.mp4",
  ])("refuses %s before any request", async url => {
    const { request } = fakeRequest({});
    await expect(safeFetch(url, opts({ request }))).rejects.toMatchObject({ code: "blocked", message: "That address is not allowed" });
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses a hostname when ANY resolved address is private", async () => {
    const { request } = fakeRequest({});
    const lookup: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.7", family: 4 }];
    await expect(safeFetch("https://files.example.com/v.mp4", opts({ request, lookup }))).rejects.toMatchObject({ code: "blocked" });
    expect(request).not.toHaveBeenCalled();
  });

  it("streams a public body to the file and pins the socket to every checked address, in order", async () => {
    const lookup: LookupFn = async () => [{ address: "2606:4700::6810:84e5", family: 6 }, { address: "93.184.216.34", family: 4 }];
    const { request, calls } = fakeRequest({ "files.example.com/v.mp4?x=1": { chunks: [Buffer.from("ab"), Buffer.from("c")], headers: { "content-type": "video/mp4" } } });
    const o = opts({ request, lookup });
    const result = await safeFetch("https://files.example.com/v.mp4?x=1", o);
    expect(result).toMatchObject({ status: 200, size: 3 });
    expect(result.head.toString()).toBe("abc");
    expect(readFileSync(o.file, "utf8")).toBe("abc");
    expect(calls).toEqual([{ host: "files.example.com", path: "/v.mp4?x=1", pinned: [{ address: "2606:4700::6810:84e5", family: 6 }, { address: "93.184.216.34", family: 4 }] }]);
  });

  it("keeps only the first HEAD_BYTES in memory", async () => {
    const big = Buffer.alloc(HEAD_BYTES + 100, 7);
    const { request } = fakeRequest({ "files.example.com/big": { chunks: [big] } });
    const o = opts({ request, maxBytes: HEAD_BYTES * 2 });
    const result = await safeFetch("https://files.example.com/big", o);
    expect(result.head.length).toBe(HEAD_BYTES);
    expect(result.size).toBe(big.length);
    expect(readFileSync(o.file).length).toBe(big.length);
  });

  it("re-checks every redirect hop and refuses a redirect to a private address", async () => {
    const { request } = fakeRequest({ "files.example.com/a": { status: 302, headers: { location: "https://internal.example.com/b" } } });
    const lookup: LookupFn = async host => host === "internal.example.com" ? [{ address: "192.168.1.20", family: 4 }] : [{ address: "93.184.216.34", family: 4 }];
    await expect(safeFetch("https://files.example.com/a", opts({ request, lookup }))).rejects.toMatchObject({ code: "blocked" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("destroys a redirect hop's response and request instead of draining it", async () => {
    const { request, responses, requests } = fakeRequest({
      "files.example.com/a": { status: 302, headers: { location: "/b" }, chunks: [Buffer.alloc(10)] },
      "files.example.com/b": { chunks: [Buffer.from("ok")] },
    });
    await safeFetch("https://files.example.com/a", opts({ request }));
    expect(responses[0].destroyed).toBe(true);
    expect(requests[0].destroy).toHaveBeenCalled();
  });

  it("refuses a redirect to http and a redirect to a literal metadata address", async () => {
    for (const location of ["http://files.example.com/b", "https://169.254.169.254/"]) {
      const { request } = fakeRequest({ "files.example.com/a": { status: 301, headers: { location } } });
      await expect(safeFetch("https://files.example.com/a", opts({ request }))).rejects.toMatchObject({ code: "blocked" });
    }
  });

  it("follows at most maxRedirects (default 3)", async () => {
    const replies: Record<string, Reply> = {};
    for (let i = 0; i < 7; i++) replies[`files.example.com/${i}`] = { status: 302, headers: { location: `/${i + 1}` } };
    const { request } = fakeRequest(replies);
    await expect(safeFetch("https://files.example.com/0", opts({ request }))).rejects.toMatchObject({ code: "too_many_redirects" });
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("reaches the Google sign-in page of a private Drive file with 5 redirects allowed", async () => {
    const google: LookupFn = async () => [{ address: "142.250.80.46", family: 4 }];
    const chain = {
      "drive.google.com/uc?export=download&id=X": { status: 303, headers: { location: "https://drive.usercontent.google.com/download?id=X&export=download" } },
      "drive.usercontent.google.com/download?id=X&export=download": { status: 302, headers: { location: "https://accounts.google.com/ServiceLogin?continue=x" } },
      "accounts.google.com/ServiceLogin?continue=x": { status: 302, headers: { location: "https://accounts.google.com/v3/signin/identifier?continue=x" } },
      "accounts.google.com/v3/signin/identifier?continue=x": { status: 302, headers: { location: "https://accounts.google.com/v3/signin/identifier?continue=x&flow=1" } },
      "accounts.google.com/v3/signin/identifier?continue=x&flow=1": { chunks: [Buffer.from("<html>Sign in</html>")] },
    };
    const three = fakeRequest(chain);
    await expect(safeFetch("https://drive.google.com/uc?export=download&id=X", opts({ request: three.request, lookup: google }))).rejects.toMatchObject({ code: "too_many_redirects" });
    const five = fakeRequest(chain);
    const result = await safeFetch("https://drive.google.com/uc?export=download&id=X", opts({ request: five.request, lookup: google, maxRedirects: 5 }));
    expect(new URL(result.url).hostname).toBe("accounts.google.com");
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

  it("counts a hanging DNS lookup against the connect timeout", async () => {
    const { request } = fakeRequest({});
    const never: LookupFn = () => new Promise(() => {});
    await expect(safeFetch("https://files.example.com/slow", opts({ request, lookup: never, connectTimeoutMs: 20 }))).rejects.toMatchObject({ code: "timeout" });
    expect(request).not.toHaveBeenCalled();
  });

  it("makes NXDOMAIN a permanent not_found", async () => {
    const nx: LookupFn = async () => { throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }); };
    await expect(safeFetch("https://nope.example/a", opts({ lookup: nx }))).rejects.toMatchObject({ code: "not_found", message: "That link's address doesn't exist." });
    const flaky: LookupFn = async () => { throw Object.assign(new Error("getaddrinfo EAI_AGAIN"), { code: "EAI_AGAIN" }); };
    await expect(safeFetch("https://nope.example/a", opts({ lookup: flaky }))).rejects.toMatchObject({ code: "network" });
  });

  it("enforces the total timeout", async () => {
    const { request } = fakeRequest({ "files.example.com/slow": { hang: true } });
    await expect(safeFetch("https://files.example.com/slow", opts({ request, totalTimeoutMs: 20 }))).rejects.toMatchObject({ code: "timeout" });
  });
});
