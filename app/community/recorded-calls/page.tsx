"use client";

/**
 * Org leader Recorded calls builder. Same Course builder and upload APIs,
 * scoped to kind=RECORDED_CALLS. Creators watch at ?tab=recorded-calls.
 */
import CourseBuilderPage from "@/app/community/course/page";

export default function RecordedCallsBuilderPage() {
  return <CourseBuilderPage kind="RECORDED_CALLS" />;
}
