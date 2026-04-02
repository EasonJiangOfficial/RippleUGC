/**
 * POST /api/videos/from-drive-folder
 *
 * List video files in a public Google Drive folder using the Drive API v3.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";

const schema = z.object({
  folderUrl: z.string().url(),
});

interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly size?: string;
  readonly mimeType: string;
}

/** MIME types we consider video files when filtering client-side. */
const VIDEO_MIME_PREFIXES = ["video/"] as const;
const VIDEO_EXTENSIONS = /\.(mp4|mov|avi|mkv|webm|wmv|flv|m4v|3gp|ts|mts)$/i;

/**
 * Extract folder ID from common Google Drive folder URL patterns:
 *  - https://drive.google.com/drive/folders/FOLDER_ID
 *  - https://drive.google.com/drive/folders/FOLDER_ID?usp=sharing
 */
function extractFolderId(url: string): string | null {
  const match = url.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

export async function POST(req: NextRequest) {
  const { error } = await requireSession();
  if (error) return error;

  const apiKey = process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "GOOGLE_API_KEY is not configured. Add it to your .env file to enable Google Drive folder scanning." },
      { status: 500 }
    );
  }

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const folderId = extractFolderId(parsed.data.folderUrl);
  if (!folderId) {
    return NextResponse.json(
      { error: "Could not extract a folder ID from that URL. Use a link like https://drive.google.com/drive/folders/FOLDER_ID" },
      { status: 400 }
    );
  }

  try {
    const sharedDriveParams = "supportsAllDrives=true&includeItemsFromAllDrives=true";
    const fields = "files(id,name,size,mimeType)";
    const videoQuery = `'${folderId}' in parents and mimeType contains 'video/'`;
    const driveApiUrl =
      `https://www.googleapis.com/drive/v3/files` +
      `?q=${encodeURIComponent(videoQuery)}` +
      `&key=${apiKey}` +
      `&fields=${encodeURIComponent(fields)}` +
      `&pageSize=100` +
      `&${sharedDriveParams}`;

    console.log("[from-drive-folder] Querying Drive API (video-only):", driveApiUrl.replace(apiKey, "REDACTED"));

    const res = await fetch(driveApiUrl);
    const rawBody = await res.text();

    console.log("[from-drive-folder] Drive API response status:", res.status);
    console.log("[from-drive-folder] Drive API response body:", rawBody);

    if (!res.ok) {
      console.error("[from-drive-folder] Drive API error:", res.status, rawBody);

      // Try to extract a specific error message from the Google API response
      let userMessage = `Google Drive API returned ${res.status}.`;
      try {
        const errJson = JSON.parse(rawBody);
        const reason = errJson?.error?.errors?.[0]?.reason ?? "";
        if (reason === "notFound" || res.status === 404) {
          userMessage += " The folder was not found. Make sure it is publicly shared (\"Anyone with the link\").";
        } else if (reason === "forbidden" || res.status === 403) {
          userMessage += " Access denied. Make sure the folder is publicly shared (\"Anyone with the link\") and the API key has Drive API enabled.";
        } else {
          userMessage += ` ${errJson?.error?.message ?? "Make sure the folder is publicly shared."}`;
        }
      } catch {
        userMessage += " Make sure the folder is publicly shared (\"Anyone with the link\").";
      }

      return NextResponse.json({ error: userMessage }, { status: 400 });
    }

    const data = JSON.parse(rawBody) as { files?: DriveFile[] };
    let files: readonly DriveFile[] = (data.files ?? []).map((f) => ({
      id: f.id,
      name: f.name,
      size: f.size ?? "0",
      mimeType: f.mimeType,
    }));

    console.log(`[from-drive-folder] Video-only query returned ${files.length} file(s)`);

    // ── Fallback: if no videos found, query ALL files and filter client-side ──
    if (files.length === 0) {
      console.log("[from-drive-folder] No videos from mimeType query — fetching ALL files in folder for debugging");

      const allQuery = `'${folderId}' in parents`;
      const allUrl =
        `https://www.googleapis.com/drive/v3/files` +
        `?q=${encodeURIComponent(allQuery)}` +
        `&key=${apiKey}` +
        `&fields=${encodeURIComponent(fields)}` +
        `&pageSize=100` +
        `&${sharedDriveParams}`;

      const allRes = await fetch(allUrl);
      const allBody = await allRes.text();

      console.log("[from-drive-folder] All-files query status:", allRes.status);
      console.log("[from-drive-folder] All-files query body:", allBody);

      if (allRes.ok) {
        const allData = JSON.parse(allBody) as { files?: DriveFile[] };
        const allFiles = allData.files ?? [];

        console.log(`[from-drive-folder] Total files in folder: ${allFiles.length}`);
        allFiles.forEach((f) => {
          console.log(`[from-drive-folder]   - ${f.name} (${f.mimeType}, size: ${f.size ?? "unknown"})`);
        });

        // Filter for video types by MIME prefix or file extension
        const videoFiles = allFiles.filter(
          (f) =>
            VIDEO_MIME_PREFIXES.some((prefix) => f.mimeType.startsWith(prefix)) ||
            VIDEO_EXTENSIONS.test(f.name)
        );

        console.log(`[from-drive-folder] Matched ${videoFiles.length} video(s) via fallback filter`);

        files = videoFiles.map((f) => ({
          id: f.id,
          name: f.name,
          size: f.size ?? "0",
          mimeType: f.mimeType,
        }));
      }
    }

    return NextResponse.json({ files });
  } catch (err) {
    console.error("[from-drive-folder] Unexpected error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to list folder contents. Check server logs for details." },
      { status: 500 }
    );
  }
}
