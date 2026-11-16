/**
 * SSRF-safe HTTPS GET for user-supplied URLs (the video import worker).
 *
 * - https only, port 443, no credentials in the URL.
 * - DNS is resolved HERE, inside the connect timeout, and every address is
 *   checked. If ANY address is private, loopback, link-local, CGNAT,
 *   multicast, unspecified, reserved, metadata or a special IPv6 range, the
 *   URL is refused.
 * - The socket is PINNED to the checked addresses through the `lookup`
 *   option, so a second DNS answer (rebinding) can never change where it
 *   connects. Node tries the checked addresses in order (IPv6 → IPv4 fallback).
 * - At most `maxRedirects` redirects (default 3). Each hop is checked again
 *   from the start, and the hop's socket is destroyed once Location is read.
 * - The body streams to `file` on disk, never into memory, with the byte cap
 *   enforced on the stream. Only the first `HEAD_BYTES` are kept in memory
 *   (for sniffing and for small HTML pages).
 *
 * Shared code: never import it from lib/mcp (the MCP layer has no network).
 */
import https from "node:https";
import net from "node:net";
import fs from "node:fs";
import { promises as dnsPromises } from "node:dns";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";

export type SafeFetchErrorCode = "blocked" | "not_found" | "too_large" | "timeout" | "network" | "too_many_redirects";

export class SafeFetchError extends Error {
  constructor(readonly code: SafeFetchErrorCode, message: string) {
    super(message);
    this.name = "SafeFetchError";
  }
}

export interface ResolvedAddress { address: string; family: number }
export type LookupFn = (hostname: string) => Promise<ResolvedAddress[]>;

export interface SafeFetchOptions {
  /** Where the body is written. The caller deletes it. */
  file: string;
  maxBytes: number;
  /** DNS plus connect, until the response headers arrive. Default 15 s. */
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
  /** Bytes written to `file`. */
  size: number;
  /** The first HEAD_BYTES of the body. */
  head: Buffer;
  /** The final URL, after redirects. */
  url: string;
}

export const HEAD_BYTES = 256 * 1024;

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
  ["::", 96], // unspecified, loopback and IPv4-compatible (::7f00:1)
  ["::ffff:0:0", 96], // IPv4-mapped
  ["::ffff:0:0:0", 96], // SIIT
  ["64:ff9b::", 96], ["64:ff9b:1::", 48], // NAT64
  ["100::", 64], ["2001::", 32], ["2001:db8::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) BLOCKED_V6.addSubnet(address, prefix, "ipv6");

/** True for any address a user-supplied URL must never reach. Not an IP = blocked. */
export function isBlockedAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 0) return true;
  return family === 4 ? BLOCKED_V4.check(address, "ipv4") : BLOCKED_V6.check(address, "ipv6");
}

const blocked = () => new SafeFetchError("blocked", "That address is not allowed");
const timedOut = () => new SafeFetchError("timeout", "Download timed out");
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

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timedOut()), ms); }),
  ]);
}

/** Every address of the host, all checked. Refused when ANY is blocked. */
async function resolvePublic(url: URL, lookup: LookupFn, ms: number): Promise<ResolvedAddress[]> {
  const host = bareHost(url);
  const literal = net.isIP(host);
  if (literal) {
    if (isBlockedAddress(host)) throw blocked();
    return [{ address: host, family: literal }];
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await withTimeout(lookup(host), ms);
  } catch (error) {
    if (error instanceof SafeFetchError) throw error;
    const code = (error as { code?: string }).code;
    if (code === "ENOTFOUND" || code === "ENODATA" || code === "EAI_NONAME") {
      throw new SafeFetchError("not_found", "That link's address doesn't exist.");
    }
    throw new SafeFetchError("network", "Could not find that host");
  }
  if (!addresses.length || addresses.some(a => isBlockedAddress(a.address))) throw blocked();
  return addresses;
}

interface Hop extends SafeFetchResult { location?: string }

function requestOnce(url: URL, pinned: ResolvedAddress[], options: SafeFetchOptions, deadline: number, connectMs: number): Promise<Hop> {
  const doRequest = options.request ?? https.request;
  return new Promise<Hop>((resolve, reject) => {
    let settled = false;
    let response: IncomingMessage | undefined;
    let req: ReturnType<typeof https.request> | undefined;
    let out: fs.WriteStream | undefined;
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
        out?.destroy();
        reject(error);
      } else resolve(value!);
    };
    const host = bareHost(url);
    try {
      req = doRequest({
        host, port: 443, method: "GET", path: `${url.pathname}${url.search}`, agent: false,
        ...(net.isIP(host) ? {} : { servername: host }),
        headers: { "user-agent": "RippleImporter/1.0", accept: "*/*", ...options.headers },
        // The pin: whatever the hostname, connect only to the checked addresses.
        lookup: ((_hostname: string, lookupOptions: { all?: boolean }, callback: (...args: unknown[]) => void) => {
          if (lookupOptions?.all) callback(null, pinned);
          else callback(null, pinned[0].address, pinned[0].family);
        }) as never,
      });
    } catch {
      finish(new SafeFetchError("network", "The download failed"));
      return;
    }
    connectTimer = setTimeout(() => finish(timedOut()), connectMs);
    totalTimer = setTimeout(() => finish(timedOut()), Math.max(0, deadline - Date.now()));
    req.on("error", () => finish(new SafeFetchError("network", "The download failed")));
    req.on("response", (res: IncomingMessage) => {
      response = res;
      clearTimeout(connectTimer);
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (REDIRECTS.has(status) && typeof location === "string") {
        // Never drain a redirect body: drop this hop's socket now.
        const hop = { status, headers: res.headers, size: 0, head: Buffer.alloc(0), url: url.href, location };
        res.destroy();
        req?.destroy();
        finish(null, hop);
        return;
      }
      const declared = Number(res.headers["content-length"]);
      if (Number.isFinite(declared) && declared > options.maxBytes) {
        finish(new SafeFetchError("too_large", "Over 500 MB"));
        return;
      }
      out = fs.createWriteStream(options.file);
      out.on("error", () => finish(new SafeFetchError("network", "The download failed")));
      out.on("drain", () => res.resume());
      const head: Buffer[] = [];
      let headSize = 0;
      let received = 0;
      res.on("data", (chunk: Buffer) => {
        if (settled) return;
        received += chunk.length;
        if (received > options.maxBytes) { finish(new SafeFetchError("too_large", "Over 500 MB")); return; }
        if (headSize < HEAD_BYTES) {
          const part = chunk.subarray(0, HEAD_BYTES - headSize);
          head.push(part);
          headSize += part.length;
        }
        if (!out!.write(chunk)) res.pause();
      });
      res.on("aborted", () => finish(new SafeFetchError("network", "The download was cut off")));
      res.on("error", () => finish(new SafeFetchError("network", "The download failed")));
      res.on("end", () => {
        if (settled) return;
        if (res.complete === false) { finish(new SafeFetchError("network", "The download was cut off")); return; }
        out!.end(() => finish(null, { status, headers: res.headers, size: received, head: Buffer.concat(head), url: url.href }));
      });
    });
    req.end();
  });
}

/** GET a user-supplied URL into `options.file`. Every failure is a SafeFetchError with a user-facing message. */
export async function safeFetch(raw: string | URL, options: SafeFetchOptions): Promise<SafeFetchResult> {
  const deadline = Date.now() + (options.totalTimeoutMs ?? 10 * 60_000);
  const maxRedirects = options.maxRedirects ?? 3;
  const lookup = options.lookup ?? defaultLookup;
  let url = checkUrl(raw);
  for (let hop = 0; ; hop++) {
    const connectMs = Math.min(options.connectTimeoutMs ?? 15_000, deadline - Date.now());
    if (connectMs <= 0) throw timedOut();
    const started = Date.now();
    const pinned = await resolvePublic(url, lookup, connectMs);
    // DNS and connect share one budget.
    const result = await requestOnce(url, pinned, options, deadline, Math.max(1, connectMs - (Date.now() - started)));
    if (result.location === undefined) return result;
    if (hop >= maxRedirects) throw new SafeFetchError("too_many_redirects", "That link redirects too many times");
    url = checkUrl(new URL(result.location, url));
  }
}
