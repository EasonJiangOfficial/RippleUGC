"use client";

/**
 * The video an editing job was based on, through `VideoDetailBody` - the ONE
 * shared body every "look at one inspiration video" surface in this app uses.
 *
 * `ReferenceVideoViewer` could not be reused verbatim: it REQUIRES a `postId`
 * (it writes a generated transcript into that post's script field) and an
 * `onUnlink` handler, and an editing request has neither - its reference is
 * immutable and it may sit on no planner row at all. So the mapping from
 * snapshot to the body's props is done here with the SAME helpers that viewer
 * uses, rather than a second body being written.
 */
import { useMemo } from "react";
import { ExternalLink } from "lucide-react";
import { VideoDetailBody } from "@/components/inspiration/VideoDetailBody";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import {
  decodeSnapshot,
  safeExternalHref,
  toPlayerPlatform,
  viewOnLabel,
} from "@/lib/planner/reference-video";
import type { EditingRequestDto } from "@/components/editing/editing-contract";

export function EditingReferenceVideo({
  request,
}: {
  request: EditingRequestDto;
}) {
  const snapshot = useMemo(
    () => decodeSnapshot(request.referenceVideoSnapshot),
    [request.referenceVideoSnapshot],
  );

  // `referenceVideoType` is the backing Prisma model, and only two values are
  // ever stored. Anything else (an older row, a hand-edited value) has no
  // insights route to call, so the body is not rendered at all.
  const source =
    request.referenceVideoType === "TREND_VIDEO" ||
    request.referenceVideoType === "PUBLIC_CREATOR_VIDEO"
      ? request.referenceVideoType
      : null;

  if (!snapshot || !source || !request.referenceVideoId) {
    return (
      <p className="text-sm text-themed-muted" data-testid="editing-reference-unavailable">
        The reference video for this job is no longer available.
      </p>
    );
  }

  const viewHref = safeExternalHref(snapshot.videoUrl ?? snapshot.postUrl);

  return (
    <div data-testid="editing-reference-video">
      <VideoDetailBody
        id={request.referenceVideoId}
        source={source}
        platform={toPlayerPlatform(snapshot.platform)}
        // The id and the source are what `/api/thumbnail` needs to re-fetch an
        // EXPIRED platform thumbnail, so passing the raw URL alone would give
        // back a poster that quietly stops loading a few days after the job
        // was sent.
        posterUrl={selfHealingThumbUrl(
          request.referenceVideoId,
          source,
          snapshot.thumbnailUrl,
        )}
        postUrl={snapshot.postUrl ?? undefined}
        title={snapshot.title?.trim() || "Untitled"}
        subtitle={
          <>
            <span className="uppercase tracking-wider">
              {snapshot.platform ?? "Unknown"}
            </span>
            {viewHref ? (
              <a
                href={viewHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                {viewOnLabel(snapshot.platform)}
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
          </>
        }
      />
    </div>
  );
}
