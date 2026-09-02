import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

function src(rel: string): string {
  return readFileSync(resolve(rel), "utf8");
}

/**
 * Pins the three Editing-page UX fixes (hover = planner wash, slideout not
 * modal, list width = planner max-w-7xl) so a later pass cannot silently
 * restore the skinny column or the centered dialog.
 */
describe("editing page UX", () => {
  it("job cards reuse the planner row hover wash", () => {
    const list = src("components/editing/EditingJobsList.tsx");
    const planner = src("components/posts/PostPlannerTable.tsx");
    expect(planner).toContain("hover:bg-[var(--surface-hover)]");
    expect(planner).toContain("transition-colors");
    expect(list).toContain("hover:bg-[var(--surface-hover)]");
    expect(list).toContain("transition-colors");
  });

  it("job detail opens in SlideoutPanel, not Modal", () => {
    const detail = src("components/posts/ReadOnlyPostDetail.tsx");
    expect(detail).toContain('from "@/components/ui/SlideoutPanel"');
    expect(detail).not.toContain('from "@/components/ui/Modal"');
    expect(detail).toContain("<SlideoutPanel");
  });

  it("the editing page uses the planner list width", () => {
    const page = src("components/creator-editing/EditingQueueView.tsx");
    const planner = src("app/posts/create/page.tsx");
    expect(planner).toContain("max-w-7xl");
    expect(page).toContain("max-w-7xl");
    expect(page).not.toContain("max-w-3xl");
  });

  it("the editing queue re-reads on a timer and when the tab is visible", () => {
    const page = src("components/creator-editing/EditingQueueView.tsx");
    expect(page).toContain("EDITING_QUEUE_POLL_MS = 15_000");
    expect(page).toContain('document.addEventListener("visibilitychange"');
    const editor = src("components/editing/EditorJobsView.tsx");
    expect(editor).toContain("EDITOR_JOBS_POLL_MS = 15_000");
    expect(editor).toContain('load("refresh")');
  });
});
