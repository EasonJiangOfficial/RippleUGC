/**
 * Supabase Storage helpers — replaces the former S3 module.
 *
 * Bucket: "videos" (must be created in the Supabase dashboard or via API).
 * All paths are relative to this bucket.
 */
import { supabase, STORAGE_BUCKET } from "@/lib/supabase";

/**
 * Generate a signed upload URL so the browser can upload directly to Supabase Storage.
 * The URL expires in 15 minutes (900 seconds).
 */
export async function createSignedUploadUrl(
  path: string
): Promise<string> {
  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUploadUrl(path);

  if (error || !data) {
    throw new Error(`Failed to create signed upload URL: ${error?.message ?? "unknown error"}`);
  }

  return data.signedUrl;
}

/**
 * Generate a signed download URL so the worker can fetch the video
 * and stream it to Instagram/TikTok. Expires in 1 hour (3600 seconds).
 */
export async function createSignedDownloadUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUrl(path, 3600);

  if (error || !data) {
    throw new Error(`Failed to create signed download URL: ${error?.message ?? "unknown error"}`);
  }

  return data.signedUrl;
}

/**
 * Delete a file from Supabase Storage.
 */
export async function deleteStorageObject(path: string): Promise<void> {
  const { error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .remove([path]);

  if (error) {
    throw new Error(`Failed to delete storage object: ${error.message}`);
  }
}

/**
 * Upload a buffer directly to Supabase Storage (server-side upload).
 * Used for Google Drive imports where the server downloads and re-uploads.
 */
export async function uploadBuffer(
  path: string,
  buffer: Buffer,
  contentType: string
): Promise<void> {
  const { error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(path, buffer, {
      contentType,
      upsert: true,
    });

  if (error) {
    throw new Error(`Failed to upload to storage: ${error.message}`);
  }
}

/**
 * Get a public URL for a file in Supabase Storage.
 * Used for in-app display and non-publishing purposes.
 */
export function getPublicUrl(path: string): string {
  const { data } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

/**
 * Get a URL for Instagram/TikTok publishing.
 * Proxies through our own API to bypass Supabase's Cloudflare Bot Management
 * which blocks Meta/TikTok download bots from fetching videos directly.
 */
export function getPublishingUrl(path: string): string {
  const appUrl = process.env.NEXTAUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "";
  return `${appUrl}/api/videos/proxy/${path}`;
}

/**
 * Upload a video buffer to a temporary public host for Instagram/TikTok publishing.
 * Returns a publicly-accessible URL that Instagram/TikTok bots can download.
 * Supabase's Cloudflare Bot Management blocks Meta's download bots, so we
 * upload the transcoded video to an external host for publishing.
 */
export async function uploadForPublishing(
  buffer: Buffer,
  filename: string
): Promise<string> {
  const FormData = (await import("form-data")).default;
  const form = new FormData();
  form.append("reqtype", "fileupload");
  form.append("fileToUpload", buffer, { filename, contentType: "video/mp4" });

  const axios = (await import("axios")).default;
  const res = await axios.post("https://catbox.moe/user/api.php", form, {
    headers: form.getHeaders(),
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
  });

  return res.data; // Returns the URL string
}

/**
 * Download a file from Supabase Storage as a Blob.
 * Used for streaming video content to the client.
 */
export async function downloadFile(path: string): Promise<Blob> {
  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .download(path);

  if (error || !data) {
    throw new Error(`Failed to download from storage: ${error?.message ?? "unknown error"}`);
  }

  return data;
}
