/**
 * Shared "Library resources" block for MEMBER-facing surfaces — the course
 * lesson pane (`MemberCourseView`) and the roadmap step row
 * (`MemberRoadmapView`) both attach `OrgResource` rows and must render the
 * IDENTICAL heading + per-kind icon + kind label + unavailable treatment so
 * the two surfaces never drift into separate vocabularies (#1166 follow-up):
 *
 *  - fix 1 (HIGH): the anchor is a `flex` (not `inline-flex`) box constrained
 *    to `min-w-0 max-w-full`, with the title in a `min-w-0 flex-1 truncate`
 *    span — an `inline-flex` sizes to its CONTENT, so the containing block's
 *    width (and therefore `truncate`'s ellipsis) never applies; a long title
 *    silently overran the card by 900–1200px and was only invisible because
 *    `app/globals.css` sets `overflow-x: clip`.
 *  - fix 2/3: a heading ("Library resources") + the shared per-kind
 *    `KindIcon` (`components/org/resource-kind-icon.tsx` — the same mapping
 *    `OrgResourcesPage`/`OrgResourcePicker` use) + a kind-label chip, instead
 *    of a bare link (roadmap) or a generic `LinkIcon` for every kind (course).
 *  - fix 4: when `downloadUrl` is null (the leader's `createSignedDownloadUrl`
 *    signing failure path) the row shows an explicit "Unavailable" chip
 *    rather than degrading to unclickable, unexplained grey text.
 */
import type { MouseEvent } from "react";
import { KindIcon, type OrgResourceKindLike } from "@/components/org/resource-kind-icon";

export interface OrgResourceAttachment {
  id: string;
  kind: OrgResourceKindLike;
  title: string;
  url: string | null;
  downloadUrl: string | null;
}

export function OrgResourceAttachmentList({
  resources,
  size = "sm",
  wrapperClassName,
  onContainerClick,
}: {
  resources: OrgResourceAttachment[];
  /** "sm" (course lesson pane) vs "xs" (compact roadmap step row). */
  size?: "sm" | "xs";
  wrapperClassName?: string;
  onContainerClick?: (e: MouseEvent) => void;
}) {
  if (resources.length === 0) return null;

  const textSize = size === "xs" ? "text-xs" : "text-sm";
  const iconClass = size === "xs" ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0";

  return (
    <div className={wrapperClassName} onClick={onContainerClick}>
      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-themed-dim">
        Library resources
      </p>
      <ul className="space-y-1.5">
        {resources.map((r) => {
          const href = r.kind === "LINK" ? r.url : r.downloadUrl;
          return (
            <li key={r.id}>
              {href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`flex min-w-0 max-w-full items-center gap-1.5 ${textSize} text-[var(--color-primary)] hover:underline`}
                >
                  <KindIcon kind={r.kind} className={`${iconClass} text-themed-muted`} />
                  <span className="min-w-0 flex-1 truncate">{r.title}</span>
                  <span className="shrink-0 text-[10px] uppercase tracking-wide text-themed-dim">
                    {r.kind}
                  </span>
                </a>
              ) : (
                <span
                  className={`flex min-w-0 max-w-full items-center gap-1.5 ${textSize} text-themed-muted`}
                >
                  <KindIcon kind={r.kind} className={`${iconClass} text-themed-dim`} />
                  <span className="min-w-0 flex-1 truncate">{r.title}</span>
                  <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-[var(--color-warning)]">
                    Unavailable
                  </span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
