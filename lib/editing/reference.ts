/**
 * "What should the editor aim for?", resolved from ONE pasted link.
 *
 * `EditRequest.referenceVideoId` is NOT NULL, and the creator has a URL, not a
 * library row id. `POST /api/posts/[id]/reference-video/from-url` already turns
 * one into the other for a planner row, so the same helper
 * (`resolvePublicCreatorVideoFromUrl`) is reused here rather than a second
 * scraper being written.
 *
 * ⚠️ BEST EFFORT, DELIBERATELY. That helper runs an INLINE RapidAPI / yt-dlp
 * scrape when the link is not already in the library: up to ~60s, and it fails
 * outright when the scrape quota is exhausted. Letting that decide whether a
 * creator can send clips to their editor would make an unrelated third-party
 * outage look like the editing feature being broken. So a failure falls back to
 * storing the URL ITSELF as the reference, with a null `referenceVideoType` and
 * a snapshot carrying the link.
 *
 * That fallback is a supported shape, not a hack: the schema documents that
 * `referenceVideoId` carries NO foreign key (ingestion churn deletes source
 * rows) and `referenceVideoType` is nullable. The editor gets a link to watch,
 * which is the entire job of this field.
 */
import {
  resolvePublicCreatorVideoFromUrl,
} from "@/lib/posts/reference-from-url";

export interface EditReference {
  referenceVideoId: string;
  referenceVideoType: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceVideoSnapshot: { videoUrl: string } | null;
}

export async function resolveEditReference(
  referenceUrl: string,
): Promise<EditReference> {
  const url = referenceUrl.trim();
  try {
    const resolved = await resolvePublicCreatorVideoFromUrl(url);
    return {
      referenceVideoId: resolved.referenceVideoId,
      referenceVideoType: resolved.type,
      referenceVideoSnapshot: { videoUrl: url },
    };
  } catch {
    return {
      referenceVideoId: url,
      referenceVideoType: null,
      referenceVideoSnapshot: { videoUrl: url },
    };
  }
}
