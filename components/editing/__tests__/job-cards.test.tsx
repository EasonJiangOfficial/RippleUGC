// @vitest-environment jsdom
/**
 * THE JOB CARD, after the owner read it on 2026-08-24: *"also what does 4/4
 * done mean also I should be able to click on the cards and it shuold display
 * the info of the post, refernce videos, ect"*.
 *
 * Three things are pinned here, and each one is a thing the row USED to do:
 *
 *   1. NO FRACTION. "{n}/4 done" was the badge restated as a number, printed
 *      one line under "0 clips · 0 refs", so it read as a count of the videos
 *      in the job. There is no number on the row at all now.
 *   2. NO PROGRESS ON A FINISHED JOB, and NO "0 clips · 0 refs". Both were
 *      true and both told the reader nothing. `PostEditAsset` has zero rows on
 *      production today, so that line was "0 clips · 0 refs" on EVERY row.
 *   3. THE CARD OPENS. A click shows the post, and a row the route could not
 *      project a detail for stays inert rather than opening an empty slideout.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditingJobsList } from "@/components/editing/EditingJobsList";
import type { EditingJobRow } from "@/lib/editing/jobs-list";

vi.mock("@/components/posts/ReadOnlyPostDetail", () => ({
  ReadOnlyPostDetail: ({ post, open }: { post: unknown; open: boolean }) =>
    open ? (
      <div data-testid="post-detail">
        {post
          ? ((post as { video?: { id?: string }; id: string }).video?.id ??
            (post as { id: string }).id)
          : "STALE"}
      </div>
    ) : null,
}));

const detail = {
  id: "p1",
  status: "SCHEDULED",
  creativePhase: "EDITING",
  description: "A video",
  script: null,
  scheduledAt: "2026-09-01T10:00:00.000Z",
  campaignId: null,
  sortOrder: null,
  editorState: "NOT_STARTED" as const,
  video: null,
  referenceVideoType: null,
  referenceVideoId: null,
  referenceVideoSnapshot: null,
};

const row = (over: Partial<EditingJobRow> = {}): EditingJobRow => ({
  id: "p1",
  state: "AWAITING_EDITOR",
  counterpartName: "Acme",
  counterpartImage: null,
  headline: "A video",
  clipCount: 0,
  refCount: 0,
  submittedAt: "2026-08-01T10:00:00.000Z",
  editStartedAt: null,
  editorDeliveredAt: null,
  editClaimDueAt: null,
  editDeliveryDueAt: null,
  paused: false,
  href: "/posts/p1",
  detail,
  ...over,
});

function draw(rows: EditingJobRow[]) {
  return render(
    <EditingJobsList
      viewer="CREATOR"
      rows={rows}
      emptyTitle="Empty"
      emptyBody="Nothing here"
    />,
  );
}

describe("the job card no longer prints a fraction", () => {
  it("shows a stepper with no '/4 done' text on a live job", () => {
    draw([row()]);
    const bar = screen.getByTestId("job-progress");
    expect(bar).toBeTruthy();
    expect(bar.textContent ?? "").not.toMatch(/\d\s*\/\s*4/);
    expect(document.body.textContent ?? "").not.toMatch(/\/4 done/);
  });

  it("names the step it is on rather than counting videos", () => {
    draw([row({ state: "EDITOR_WORKING" })]);
    expect(screen.getByTestId("job-progress").getAttribute("aria-label")).toContain(
      "Step 2 of 4: Editing",
    );
  });

  it("drops the progress element entirely once the round trip is over", () => {
    draw([row({ state: "EDITOR_FINISHED" })]);
    expect(screen.queryByTestId("job-progress")).toBeNull();
  });
});

describe("the clip and reference counts", () => {
  it("say nothing when the job carries no hand-off files", () => {
    draw([row()]);
    expect(screen.queryByTestId("job-asset-counts")).toBeNull();
  });

  it("still say it when there is something to count", () => {
    draw([row({ clipCount: 3, refCount: 1 })]);
    expect(screen.getByTestId("job-asset-counts").textContent).toContain("3 clips");
    expect(screen.getByTestId("job-asset-counts").textContent).toContain("1 ref");
  });
});

describe("the card opens", () => {
  it("shows the post detail when the card is clicked", async () => {
    draw([row()]);
    expect(screen.queryByTestId("post-detail")).toBeNull();
    await userEvent.click(screen.getByTestId("job-open-detail"));
    expect(screen.getByTestId("post-detail").textContent).toBe("p1");
  });

  it("stays inert when the route could not project a detail", () => {
    draw([row({ detail: null })]);
    expect(screen.queryByTestId("job-open-detail")).toBeNull();
  });

  it("closes the slideout when the open row leaves the list", async () => {
    const { rerender } = draw([row()]);
    await userEvent.click(screen.getByTestId("job-open-detail"));
    expect(screen.getByTestId("post-detail").textContent).toBe("p1");
    rerender(
      <EditingJobsList
        viewer="CREATOR"
        rows={[]}
        emptyTitle="Empty"
        emptyBody="Nothing here"
      />,
    );
    expect(screen.queryByTestId("post-detail")).toBeNull();
  });

  it("an open slideout follows a live row reload, not a frozen copy of the old cut", async () => {
    const first = row({
      detail: { ...detail, video: { id: "cut-1" } } as unknown as typeof detail,
    });
    const { rerender } = draw([first]);
    await userEvent.click(screen.getByTestId("job-open-detail"));
    expect(screen.getByTestId("post-detail").textContent).toBe("cut-1");
    rerender(
      <EditingJobsList
        viewer="CREATOR"
        rows={[
          row({
            state: "DELIVERED",
            detail: {
              ...detail,
              video: { id: "cut-2" },
            } as unknown as typeof detail,
          }),
        ]}
        emptyTitle="Empty"
        emptyBody="Nothing here"
      />,
    );
    expect(screen.getByTestId("post-detail").textContent).toBe("cut-2");
  });
});

describe("the card hover matches the planner row", () => {
  it("uses the same lighter wash and transition-colors", () => {
    draw([row()]);
    const card = screen.getByTestId("editing-job-row");
    expect(card.className).toContain("hover:bg-[var(--surface-hover)]");
    expect(card.className).toContain("transition-colors");
  });
});

// Owner, 2026-10-16: "for the editors why cant they see the brand for each job".
describe("the job's deal (brand) on the card", () => {
  it("shows the deal name when the row carries one, and nothing when it does not", () => {
    const { unmount } = draw([row({ brandName: "Higgsfield", brandColor: "#84cc16" })]);
    expect(screen.getByTestId("job-brand").textContent).toBe("Higgsfield");
    unmount();
    draw([row()]);
    expect(screen.queryByTestId("job-brand")).toBeNull();
  });
});
