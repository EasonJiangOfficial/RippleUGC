"use client";

/**
 * Staff Recorded calls, inside the editor workspace. Same Course builder and
 * upload APIs as the org leader's page, scoped to kind=RECORDED_CALLS.
 * See app/editor/resources/page.tsx for why it is mounted here.
 */
import CourseBuilderPage from "@/app/community/course/page";

export default function StaffRecordedCallsPage() {
  return <CourseBuilderPage kind="RECORDED_CALLS" />;
}
