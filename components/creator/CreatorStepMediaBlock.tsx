"use client";

import { FileText, Link as LinkIcon, PlayCircle } from "lucide-react";
import { OrgResourceAttachmentList } from "@/components/community/OrgResourceAttachmentList";
import type { CreatorStepMedia } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * The material an admin attached to one creator-roadmap step: a video, a PDF,
 * written notes, links, and library attachments — whichever of them the source
 * lesson actually has.
 *
 * Owner 2026-08-15: *"for roadmap items it should be able to hold videos,
 * files, links, ect"*. All of it comes from ONE platform-org `Lesson`, resolved
 * and signed server-side (`resolveCreatorStepMedia`), so this component only
 * renders — it fetches nothing and knows no storage paths.
 *
 * Not `MemberCourseView`: that is a course player with a finish gate. A creator
 * step completes from live product state, never from watching anything.
 *
 * Every URL here can be `null` (no asset OR signing failed). Each section
 * simply does not render. If NOTHING resolved, the whole block returns null.
 *
 * ⛳ `showVideo` IS OFF WHENEVER THE STEP HAS A GATING VIDEO (2026-09-04). The
 * sequence's player is `CreatorStepVideo`, which plays the SAME lesson through
 * the creator video routes so the watch can be banked and the step can finish.
 * Rendering this block's own `<video>` beside it would put two players of one
 * lesson in one row, and only one of them would count. So the card passes
 * `showVideo={!step.video}` and this block falls back to what it is for:
 * the PDF, the notes, the links and the library files under the player.
 */
export function CreatorStepMediaBlock({
  media,
  showVideo = true,
}: {
  media: CreatorStepMedia;
  showVideo?: boolean;
}) {
  const video = showVideo ? media.videoUrl : null;
  const hasAnything =
    !!video ||
    !!media.pdfUrl ||
    !!media.textContent ||
    media.links.length > 0 ||
    media.resources.length > 0;
  if (!hasAnything) return null;

  return (
    <div
      data-testid={`step-media-${media.lessonId}`}
      className="mt-3 border border-[var(--hairline)] bg-[var(--surface)] p-3"
    >
      <p className="mb-2 flex items-center gap-1.5 font-mono text-micro uppercase text-themed-muted">
        <PlayCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{media.title}</span>
        {media.durationSec !== null && (
          <span className="shrink-0 tabular-nums text-themed-dim">
            {formatDuration(media.durationSec)}
          </span>
        )}
      </p>

      {video && (
        <video
          src={video}
          controls
          preload="metadata"
          playsInline
          className="aspect-video w-full bg-[var(--surface)]"
        />
      )}

      {media.pdfUrl && (
        <a
          href={media.pdfUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 inline-flex items-center gap-1.5 text-sm text-[var(--color-primary)] hover:underline"
        >
          <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Open the PDF
        </a>
      )}

      {media.textContent && (
        <div className="mt-3 whitespace-pre-line text-sm leading-relaxed text-themed">
          {media.textContent}
        </div>
      )}

      {media.links.length > 0 && (
        <div className="mt-3 border-t border-[var(--hairline)] pt-3">
          <p className="mb-2 font-mono text-micro uppercase text-themed-muted">Links</p>
          <ul className="space-y-1.5">
            {media.links.map((l, i) => (
              <li key={`${l.url}-${i}`}>
                <a
                  href={l.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-w-0 max-w-full items-center gap-1.5 text-sm text-[var(--color-primary)] hover:underline"
                >
                  <LinkIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{l.label}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {media.resources.length > 0 && (
        <OrgResourceAttachmentList
          resources={[...media.resources]}
          size="xs"
          wrapperClassName="mt-3 border-t border-[var(--hairline)] pt-3"
        />
      )}
    </div>
  );
}

/** m:ss, or h:mm:ss past an hour. Mirrors the course pane's readout. */
function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  return `${hours > 0 ? `${hours}:` : ""}${mm}:${String(seconds).padStart(2, "0")}`;
}
