import { createSignedDownloadUrl } from "@/lib/storage";

/** Resolve a stored brand logo path or URL to a fetchable URL. */
export async function resolveBrandLogo(
  stored: string | null,
  logPrefix = "brand-logo",
): Promise<string | null> {
  if (!stored) return null;
  if (stored.startsWith("http://") || stored.startsWith("https://")) return stored;
  try {
    return await createSignedDownloadUrl(stored, 3600);
  } catch (err) {
    console.error(`[${logPrefix}] Failed to sign brand logo URL:`, err);
    return null;
  }
}
