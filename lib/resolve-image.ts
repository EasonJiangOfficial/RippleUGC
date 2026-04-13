/**
 * Resolve a stored User.image or Brand.brandLogo value to a URL a browser
 * can render. Returns:
 *  - the value as-is for http(s) URLs (e.g. Google profile pictures)
 *  - a short-lived signed S3 URL for storage paths
 *  - null when no image is set or the signing call fails
 */
import { createSignedDownloadUrl } from "@/lib/storage";

export async function resolveDisplayImage(
  stored: string | null | undefined,
  expiresInSeconds = 3600,
): Promise<string | null> {
  if (!stored) return null;
  if (stored.startsWith("http://") || stored.startsWith("https://")) {
    return stored;
  }
  try {
    return await createSignedDownloadUrl(stored, expiresInSeconds);
  } catch (err) {
    console.error("[resolve-image] Failed to sign image URL:", err);
    return null;
  }
}
