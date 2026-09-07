/**
 * POST /api/videos/from-drive-folder
 *
 * List video files in a public Google Drive folder using the Drive API v3.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSoftwareFeatureUser } from "@/lib/plan";
import { isVideoFile } from "@/lib/drive/video-file";

const schema = z.object({
  folderUrl: z.string().url(),
});

interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly size?: string;
  readonly mimeType: string;
}

/** Stop runaway pagination — 20 pages × 1000 = 20k files is far beyond any real folder. */
const MAX_PAGES = 20;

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
  // Drive folder scanning feeds the Pro-only batch importer — gate it Pro so a
  // Free user can't enumerate a Drive folder to drive the batch flow.
  const { error } = await requireSoftwareFeatureUser();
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
    // Fetch EVERY non-trashed file in the folder (paginated), then decide what
    // is a video using mimeType OR extension. We deliberately do NOT use a
    // `mimeType contains 'video/'` query: Drive routinely reports
    // `application/octet-stream` for valid videos (.mov/.mkv, editor/rclone
    // uploads), and a mimeType query silently drops them — the exact cause of
    // "it randomly excluded some videos from the folder".
    const fields = "nextPageToken,files(id,name,size,mimeType)";
    const collected: DriveFile[] = [];
    let pageToken: string | undefined;
    let pages = 0;

    do {
      const params = new URLSearchParams({
        q: `'${folderId}' in parents and trashed = false`,
        key: apiKey,
        fields,
        pageSize: "1000",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
      });
      if (pageToken) params.set("pageToken", pageToken);

      const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`);
      const rawBody = await res.text();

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

      const data = JSON.parse(rawBody) as { files?: DriveFile[]; nextPageToken?: string };
      for (const f of data.files ?? []) {
        collected.push({ id: f.id, name: f.name, size: f.size ?? "0", mimeType: f.mimeType });
      }
      pageToken = data.nextPageToken;
      pages += 1;
    } while (pageToken && pages < MAX_PAGES);

    const files: readonly DriveFile[] = collected.filter((f) => isVideoFile(f.name, f.mimeType));

    // The pagination loop bails out at MAX_PAGES even if Drive still has a
    // nextPageToken (a pathologically large folder, >20k files). When that
    // happens the returned list is PARTIAL — without a signal the UI would
    // present an incomplete folder as if it were the whole thing. Surface
    // `truncated: true` so the client can warn the user the list is incomplete.
    const truncated = pageToken != null && pages >= MAX_PAGES;

    console.log(
      `[from-drive-folder] Scanned ${collected.length} file(s) across ${pages} page(s), matched ${files.length} video(s)${truncated ? " (TRUNCATED — folder exceeds scan limit)" : ""}`
    );

    return NextResponse.json({ files, truncated });
  } catch (err) {
    console.error("[from-drive-folder] Unexpected error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to list folder contents. Check server logs for details." },
      { status: 500 }
    );
  }
}
