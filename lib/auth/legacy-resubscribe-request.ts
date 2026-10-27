import { createHmac, timingSafeEqual } from "node:crypto";
export const LEGACY_ELIGIBILITY_PATH = "/api/internal/legacy-resubscribe-eligibility";
const DOMAIN = "legacy-resubscribe-eligibility-v1";
const WINDOW_SECONDS = 300;
function secret(): string {
  const value = process.env.NEXTAUTH_SECRET;
  if (!value) throw new Error("Worker eligibility authentication is not configured");
  return value;
}
/** Domain, method and exact path bind this proof to this read-only operation. */
export function signLegacyEligibility(body: string, timestamp: string): string {
  return createHmac("sha256", secret()).update(`${DOMAIN}\nPOST\n${LEGACY_ELIGIBILITY_PATH}\n${timestamp}\n${body}`).digest("hex");
}
export function verifyLegacyEligibility(body: string, timestamp: string | null, signature: string | null, now = Math.floor(Date.now() / 1000)): boolean {
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || !signature || !/^[a-f0-9]{64}$/.test(signature) || !process.env.NEXTAUTH_SECRET) return false;
  const seconds = Number(timestamp);
  if (!Number.isSafeInteger(seconds) || Math.abs(now - seconds) > WINDOW_SECONDS) return false;
  return timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(signLegacyEligibility(body, timestamp), "hex"));
}
function serverOrigin(): string {
  // Deliberately require the configured server origin: no production fallback or caller URL.
  const value = process.env.NEXTAUTH_URL;
  if (!value) throw new Error("Worker eligibility origin is not configured");
  const url = new URL(value);
  const qaLoopback = (globalThis as { __qaPreflightInstalled?: boolean }).__qaPreflightInstalled === true && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" || (url.protocol !== "https:" && !(url.protocol === "http:" && qaLoopback))) throw new Error("Worker eligibility origin is not secure");
  return url.origin;
}
export async function fetchLegacyEligibility(messageKey: string, to: string): Promise<boolean> {
  const url = `${serverOrigin()}${LEGACY_ELIGIBILITY_PATH}`;
  const body = JSON.stringify({ messageKey, to });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signLegacyEligibility(body, timestamp); // Fails before network if auth absent.
  const response = await fetch(url, { method: "POST", body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000), headers: {
    "content-type": "application/json", "x-ripple-timestamp": timestamp, "x-ripple-signature": signature,
  } });
  if (!response.ok) throw new Error("Worker eligibility request failed");
  const text = await response.text();
  if (text.length > 128) throw new Error("Worker eligibility response malformed");
  let result: unknown;
  try { result = JSON.parse(text); } catch { throw new Error("Worker eligibility response malformed"); }
  if (!result || typeof result !== "object" || Object.keys(result).length !== 1 || typeof (result as { eligible?: unknown }).eligible !== "boolean") throw new Error("Worker eligibility response malformed");
  return (result as { eligible: boolean }).eligible;
}
