/**
 * SSRF-safe HTTPS GET for user-supplied URLs (the video import worker).
 *
 * - https only, port 443, no credentials in the URL.
 * - DNS is resolved HERE and every address is checked. If any address is
 *   private, loopback, link-local, CGNAT, multicast, unspecified, metadata or
 *   an IPv6 ULA/link-local/mapped address, the URL is refused.
 * - The socket is PINNED to the checked address through the `lookup` option,
 *   so a second DNS answer (rebinding) can never change where it connects.
 * - At most 3 redirects. Each hop is checked again from the start.
 * - A connect timeout (until the response headers), a total timeout, and a
 *   byte cap that is enforced on the stream, not only on Content-Length.
 *
 * Shared code: never import it from lib/mcp (the MCP layer has no network).
 */
import https from "node:https";
import net from "node:net";
import { promises as dnsPromises } from "node:dns";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";

export type SafeFetchErrorCode = "blocked" | "too_large" | "timeout" | "network" | "too_many_redirects";

export class SafeFetchError extends Error {
  constructor(readonly code: SafeFetchErrorCode, message: string) {
    super(message);
    this.name = "SafeFetchError";
  }
}

export interface ResolvedAddress { address: string; family: number }
export type LookupFn = (hostname: string) => Promise<ResolvedAddress[]>;

export interface SafeFetchOptions {
  maxBytes: number;
  /** Until the response headers arrive. Default 15 s. */
  connectTimeoutMs?: number;
  /** The whole fetch, redirects and body included. Default 10 min. */
  totalTimeoutMs?: number;
  /** Default 3. */
  maxRedirects?: number;
  headers?: Record<string, string>;
  /** Test seams. */
  lookup?: LookupFn;
  request?: typeof https.request;
}

export interface SafeFetchResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  /** The final URL, after redirects. */
  url: string;
}

// Two lists: node's BlockList matches an IPv4 query against an IPv6
// ::ffff:0:0/96 rule, so one shared list would block every IPv4 address.
const BLOCKED_V4 = new net.BlockList();
const BLOCKED_V6 = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) BLOCKED_V4.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 128], ["::1", 128], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["100::", 64],
  ["2001::", 32], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) BLOCKED_V6.addSubnet(address, prefix, "ipv6");

/** True for any address a user-supplied URL must never reach. Not an IP = blocked. */
export function isBlockedAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 0) return true;
  return family === 4 ? BLOCKED_V4.check(address, "ipv4") : BLOCKED_V6.check(address, "ipv6");
}

const blocked = () => new SafeFetchError("blocked", "That address is not allowed");
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const defaultLookup: LookupFn = hostname => dnsPromises.lookup(hostname, { all: true, verbatim: true });

const bareHost = (url: URL) => url.hostname.replace(/^\[|\]$/g, "").toLowerCase();

/** Throws `blocked` unless the URL is https on 443 with no credentials. */
export function checkUrl(raw: string | URL): URL {
  let url: URL;
  try { url = new URL(String(raw)); } catch { throw blocked(); }
  if (url.protocol !== "https:" || url.username || url.password) throw blocked();
  if (url.port !== "" && url.port !== "443") throw blocked();
  const host = bareHost(url);
  if (!host || host === "localhost" || host.endsWith(".localhost")) throw blocked();
  return url;
}

async function resolvePublic(url: URL, lookup: LookupFn): Promise<ResolvedAddress> {
  const host = bareHost(url);
  const literal = net.isIP(host);
  if (literal) {
    if (isBlockedAddress(host)) throw blocked();
    return { address: host, family: literal };
  }
  let addresses: ResolvedAddress[];
  try { addresses = await lookup(host); } catch { throw new SafeFetchError("network", "Could not find that host"); }
  if (!addresses.length || addresses.some(a => isBlockedAddress(a.address))) throw blocked();
  return addresses[0];
}

interface Hop extends SafeFetchResult { location?: string }

function requestOnce(url: URL, pinned: ResolvedAddress, options: SafeFetchOptions, deadline: number): Promise<Hop> {
  const doRequest = options.request ?? https.request;
  const connectMs = Math.min(options.connectTimeoutMs ?? 15_000, Math.max(0, deadline - Date.now()));
  return new Promise<Hop>((resolve, reject) => {
    let settled = false;
    let response: IncomingMessage | undefined;
    let req: ReturnType<typeof https.request> | undefined;
    let connectTimer: NodeJS.Timeout | undefined;
    let totalTimer: NodeJS.Timeout | undefined;
    const finish = (error: SafeFetchError | null, value?: Hop) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      clearTimeout(totalTimer);
      if (error) {
        response?.destroy();
        req?.destroy();
        reject(error);
      } else resolve(value!);
    };
    const host = bareHost(url);
    try {
      req = doRequest({
        host, port: 443, method: "GET", path: `${url.pathname}${url.search}`, agent: false,
        ...(net.isIP(host) ? {} : { servername: host }),
        headers: { "user-agent": "RippleImporter/1.0", accept: "*/*", ...options.headers },
        // The pin: whatever the hostname, connect only to the checked address.
        lookup: ((_hostname: string, lookupOptions: { all?: boolean }, callback: (...args: unknown[]) => void) => {
          if (lookupOptions?.all) callback(null, [pinned]);
          else callback(null, pinned.address, pinned.family);
        }) as never,
      });
    } catch {
      finish(new SafeFetchError("network", "The download failed"));
      return;
    }
    connectTimer = setTimeout(() => finish(new SafeFetchError("timeout", "Download timed out")), connectMs);
    totalTimer = setTimeout(() => finish(new SafeFetchError("timeout", "Download timed out")), Math.max(0, deadline - Date.now()));
    req.on("error", () => finish(new SafeFetchError("network", "The download failed")));
    req.on("response", (res: IncomingMessage) => {
      response = res;
      clearTimeout(connectTimer);
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (REDIRECTS.has(status) && typeof location === "string") {
        res.resume();
        finish(null, { status, headers: res.headers, body: Buffer.alloc(0), url: url.href, location });
        return;
      }
      const declared = Number(res.headers["content-length"]);
      if (Number.isFinite(declared) && declared > options.maxBytes) {
        finish(new SafeFetchError("too_large", "Over 500 MB"));
        return;
      }
      const chunks: Buffer[] = [];
      let received = 0;
      res.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > options.maxBytes) finish(new SafeFetchError("too_large", "Over 500 MB"));
        else chunks.push(chunk);
      });
      res.on("aborted", () => finish(new SafeFetchError("network", "The download was cut off")));
      res.on("error", () => finish(new SafeFetchError("network", "The download failed")));
      res.on("end", () => {
        if (res.complete === false) finish(new SafeFetchError("network", "The download was cut off"));
        else finish(null, { status, headers: res.headers, body: Buffer.concat(chunks), url: url.href });
      });
    });
    req.end();
  });
}

/** GET a user-supplied URL. Every failure is a SafeFetchError with a user-facing message. */
export async function safeFetch(raw: string | URL, options: SafeFetchOptions): Promise<SafeFetchResult> {
  const deadline = Date.now() + (options.totalTimeoutMs ?? 10 * 60_000);
  const maxRedirects = options.maxRedirects ?? 3;
  const lookup = options.lookup ?? defaultLookup;
  let url = checkUrl(raw);
  for (let hop = 0; ; hop++) {
    const pinned = await resolvePublic(url, lookup);
    if (Date.now() >= deadline) throw new SafeFetchError("timeout", "Download timed out");
    const result = await requestOnce(url, pinned, options, deadline);
    if (result.location === undefined) return result;
    if (hop >= maxRedirects) throw new SafeFetchError("too_many_redirects", "That link redirects too many times");
    url = checkUrl(new URL(result.location, url));
  }
}
