/**
 * Shared per-kind icon for OrgResource rows (IMAGE / PDF / VIDEO / LINK).
 *
 * The verified-distinct mapping originally lives in
 * `components/org/OrgResourcesPage.tsx` (owned by another agent — not edited
 * here) and was duplicated a second time in `OrgResourcePicker.tsx`. Extracted
 * here so every consumer this agent owns (`OrgResourcePicker`,
 * `MemberCourseView`, `MemberRoadmapView`) shares ONE mapping instead of a
 * third copy or a generic fallback icon (#1166 follow-up, fix 3).
 */
import { FileText, Image as ImageIcon, Link2, Video } from "lucide-react";

export type OrgResourceKindLike = "IMAGE" | "PDF" | "VIDEO" | "LINK";

export function KindIcon({
  kind,
  className,
}: {
  kind: OrgResourceKindLike;
  className?: string;
}) {
  const cls = className ?? "h-3.5 w-3.5 shrink-0 text-themed-muted";
  switch (kind) {
    case "IMAGE":
      return <ImageIcon className={cls} />;
    case "PDF":
      return <FileText className={cls} />;
    case "VIDEO":
      return <Video className={cls} />;
    case "LINK":
      return <Link2 className={cls} />;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}
