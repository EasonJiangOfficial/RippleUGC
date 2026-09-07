"use client";

import { FileText, Link as LinkIcon, PlayCircle } from "lucide-react";
import { OrgResourceAttachmentList } from "@/components/community/OrgResourceAttachmentList";
import {
  formatLessonDuration,
  type CreatorStepMedia,
} from "@/lib/creator/onboarding-roadmap-shared";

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
 * ⛳ THE ROADMAP STEP ROW IS ITS CALLER, AND IT PASSES `showVideo={false}`
 * (2026-09-05). Owner: *"cancel this course thing, revert it to the video in
 * the onbaridng"*, then *"revert the row"* — so the row carries the player
 * again, and the player is `CreatorStepVideo`, which plays the SAME lesson
 * through the creator video routes so the watch is banked and a step that
 * requires it can finish.
 *
 * That is the whole reason `showVideo` exists. Rendering this block's own
 * `<video>` beside `CreatorStepVideo` would put two players of one lesson in
 * one row, and only one of them would count — a watch to the end that finishes
 * nothing. With the flag off, this block is what it was always for underneath:
 * the PDF, the notes, the links and the library files.
 *
 * (`/roadmap/course` was its only caller for four hours on 2026-09-05, under
 * the ruling the two sentences above superseded. That page is deleted.)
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
            {formatLessonDuration(media.durationSec)}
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
