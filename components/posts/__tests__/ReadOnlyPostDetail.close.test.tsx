// @vitest-environment jsdom
/**
 * If the open post disappears on refresh, the slideout must close rather than
 * keep showing the last rendered row.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { ReadOnlyPostDetail } from "@/components/posts/ReadOnlyPostDetail";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

vi.mock("@/components/ui/SlideoutPanel", () => ({
  SlideoutPanel: ({
    open,
    children,
  }: {
    open: boolean;
    children: ReactNode;
  }) => (open ? <div data-testid="slideout">{children}</div> : null),
}));

vi.mock("@/components/posts/ReferenceVideoViewer", () => ({
  EmbedFrame: () => null,
}));

vi.mock("@/components/editor/EditorClipAssets", () => ({
  EditorClipAssets: () => null,
}));

const post: ViewerPlannerPost = {
  id: "p1",
  status: "SCHEDULED",
  creativePhase: "EDITING",
  description: "A video",
  script: null,
  scheduledAt: "2026-09-01T10:00:00.000Z",
  campaignId: null,
  sortOrder: null,
  editorState: "NOT_STARTED",
  video: null,
  referenceVideoType: null,
  referenceVideoId: null,
  referenceVideoSnapshot: null,
};

describe("ReadOnlyPostDetail close when the post is gone", () => {
  it("closes and calls onClose when open stays true but post becomes null", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <ReadOnlyPostDetail post={post} open onClose={onClose} />,
    );
    expect(screen.getByTestId("slideout")).toBeTruthy();
    rerender(<ReadOnlyPostDetail post={null} open onClose={onClose} />);
    expect(screen.queryByTestId("slideout")).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });

  it("shows a revision note when the editor jobs payload carries one", () => {
    render(
      <ReadOnlyPostDetail
        post={{ ...post, latestRevisionNote: "Recut the hook" }}
        open
        onClose={() => undefined}
      />,
    );
    expect(screen.getByTestId("viewer-revision-note").textContent).toContain(
      "Recut the hook",
    );
  });

  it("shows the creator's hand-off note above the revision note, line breaks kept", () => {
    render(
      <ReadOnlyPostDetail
        post={{ ...post, handOffNote: "Open on the reveal.\nNo music.", latestRevisionNote: "Recut the hook" }}
        open
        onClose={() => undefined}
      />,
    );
    const note = screen.getByTestId("viewer-handoff-note");
    expect(note.textContent).toBe("Open on the reveal.\nNo music.");
    expect(note.className).toContain("whitespace-pre-wrap");
    expect(note.className).not.toContain("warning");
    expect(screen.getByText("Notes from the creator")).toBeTruthy();
    const revision = screen.getByTestId("viewer-revision-note");
    expect(note.compareDocumentPosition(revision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("renders no hand-off note when there is none", () => {
    render(<ReadOnlyPostDetail post={{ ...post, handOffNote: null }} open onClose={() => undefined} />);
    expect(screen.queryByTestId("viewer-handoff-note")).toBeNull();
    expect(screen.queryByText("Notes from the creator")).toBeNull();
  });
});
