import { redactMcpSecrets } from "./redact";
import { createHash } from "node:crypto";
import { sharedRedis } from "@/lib/rate-limit";

export interface ClientMetadata { client_id: string; redirect_uris: string[] }
export const CURSOR_CLIENT_ID = "https://cursor.com/oauth/mcp-client.json";
const HOSTS = new Set(["claude.ai", "claude.com", "chatgpt.com", "grok.com"]);
const FRESH_MS = 60 * 60 * 1000;
const MAX_AGE_MS = 7 * 24 * FRESH_MS;

export function validateClientId(value: string): URL | null {
  try {
    const url = new URL(value);
    const trusted = value === CURSOR_CLIENT_ID || HOSTS.has(url.hostname);
    return url.protocol === "https:" && trusted && !url.username && !url.password && !url.port && !value.includes("#") && !/[\\\s]/.test(value) ? url : null;
  } catch { return null; }
}

function validateDocument(value: unknown, url: string): ClientMetadata | null {
  if (!value || typeof value !== "object") return null;
  const doc = value as Partial<ClientMetadata>;
  if (doc.client_id !== url || !Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length || !doc.redirect_uris.every(uri => typeof uri === "string")) return null;
  // Do not trust or retain client_name, logos, assertions, or other metadata.
  return { client_id: url, redirect_uris: doc.redirect_uris };
}

/** Stream cap also applies without Content-Length and while decoding a chunked response. */
export async function readCappedText(response: { body: ReadableStream<Uint8Array> | null }, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new Error("Body too large"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}

export async function fetchClientMetadata(url: string): Promise<ClientMetadata | null> {
  if (!validateClientId(url)) return null;
  // sharedRedis applies getKeyPrefix() to GET/SET, including these cache keys.
  const redis = sharedRedis();
  const key = `mcp:cimd:${createHash("sha256").update(url).digest("hex")}`;
  const cached = await redis.get(key); // Redis failure must not fall back to a live fetch.
  let stale: ClientMetadata | null = null;
  if (cached) {
    try {
      const entry = JSON.parse(cached);
      const age = Date.now() - entry.fetchedAt;
      const doc = validateDocument(entry.doc, url);
      if (doc && Number.isFinite(age) && age >= 0 && age < MAX_AGE_MS) {
        if (age < FRESH_MS) return doc;
        stale = doc;
      }
    } catch { /* An invalid cache value is never used. */ }
  }
  let doc: ClientMetadata;
  try {
    const response = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000), headers: { Accept: "application/json" } });
    if (!response.ok || !/^application\/(?:[\w.+-]+\+)?json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) throw new Error("Invalid client metadata");
    const validated = validateDocument(JSON.parse(await readCappedText(response, 64 * 1024)), url);
    if (!validated) throw new Error("Invalid client metadata");
    doc = validated;
  } catch {
    if (stale) console.info(JSON.stringify({ evt: "mcp.cimd_stale" }));
    else console.error(redactMcpSecrets({ evt: "mcp.cimd_fail", client_id: new URL(url).host }));
    return stale;
  }
  await redis.set(key, JSON.stringify({ doc, fetchedAt: Date.now() }), "EX", MAX_AGE_MS / 1000);
  return doc;
}
