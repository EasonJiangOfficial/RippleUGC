import { redactLogText } from "@/lib/log-redact";

/** A presigned S3 URL is a bearer credential (access key id, signature, and a
 * session token for temporary keys). The journal never stores one: the SCHEDULE
 * body holds the credential-free object URL, and every send signs the stamped
 * (lock-verified) storage path afresh, right before the HTTP call.
 *
 * No imports beyond the pure redactor, so the journal can use the guard without
 * pulling in the S3 client. Signing is passed in by the caller. */
export const SWELLO_MEDIA_LIFETIME_SECONDS = 3_600;

export type SwelloSignMedia = (storagePath: string, seconds: number) => Promise<string>;

/** scheme://host/path of a media URL: the query (where a presigned URL keeps
 * its credentials) and fragment are dropped. Throws on anything that is not
 * plain https without userinfo. */
export function swelloStoredMediaUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Swello media URL must be plain https");
  return `${url.origin}${url.pathname}`;
}

/** True when any `*_url` field anywhere in `value` carries a signing credential
 * (the same rule lib/log-redact.ts redacts from logs). Captions and other text
 * are not inspected: only the URL fields a provider body can hold. */
export function swelloBodyCarriesSignedUrl(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(item => swelloBodyCarriesSignedUrl(item, depth + 1));
  return Object.entries(value as Record<string, unknown>).some(([key, field]) =>
    typeof field === "string" ? key.endsWith("_url") && redactLogText(field) !== field : swelloBodyCarriesSignedUrl(field, depth + 1));
}

/** A fresh signature for one send. `storagePath` must come from the stamp the
 * caller's locked claim verified, never from the stored body: a legacy row's
 * stored URL (signed at authorization, long expired) is never sent or trusted. */
export async function signSwelloMediaForSend(storagePath: unknown, sign: SwelloSignMedia): Promise<string> {
  if (typeof storagePath !== "string" || !storagePath) throw new Error("Swello send has no stamped video");
  const signed = await sign(storagePath, SWELLO_MEDIA_LIFETIME_SECONDS);
  swelloStoredMediaUrl(signed);
  return signed;
}
