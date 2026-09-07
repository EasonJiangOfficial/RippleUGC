"use client";

/**
 * The Suspense fallback for /editor/course, as a CLIENT component.
 *
 * ⚠️ IT EXISTS FOR ONE REASON: `app/editor/course/page.tsx` is a SERVER
 * component. It `await`s `requireEditor()`, `platformCourseOrgId()` and
 * `approvedEditorSince()`, so it cannot be `"use client"` and therefore cannot
 * call `useEditorT` — and its fallback was the last hard-coded English string
 * left on the editor surface.
 *
 * The key it reads (`course.loading`) already existed and was already
 * translated into all four languages; nothing but the server/client boundary
 * was keeping it stranded. Twelve lines is cheaper than the alternative, which
 * was threading a pre-resolved string down from a layout that does not know
 * the reader's locale either.
 */
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

export function CourseLoading() {
  const t = useEditorT("workspace");
  return (
    <div className="flex justify-center py-16">
      <RippleLoader label={t("course.loading")} size={28} />
    </div>
  );
}
