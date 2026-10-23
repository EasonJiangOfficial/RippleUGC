// @vitest-environment jsdom
/**
 * AdminEditJobQueue render tests. Real lib/admin/api-fetch parsing, fetch
 * stubbed at the network boundary.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AdminEditJobQueue, {
  type AdminEditJobDto,
} from "@/app/admin/components/AdminEditJobQueue";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function job(over: Partial<AdminEditJobDto> = {}): AdminEditJobDto {
  return {
    id: "p1",
    title: "Morning routine cut",
    scheduledAt: "2026-08-20T10:00:00.000Z",
    createdAt: "2026-08-19T10:00:00.000Z",
    creativePhase: "EDITING",
    editorState: "IN_PROGRESS",
    creator: { name: "Casey", email: "casey@example.com" },
    editor: { name: "Sam", email: "sam@example.com" },
    revisionCount: 2,
    editNetMs: 5_400_000,
    breakCount: 1,
    editStartedAt: "2026-08-19T11:00:00.000Z",
    editDoneAt: null,
    deliveredAt: null,
    heldReason: null,
    ...over,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminEditJobQueue", () => {
  it("shows claimed public work and cancelled history with their real states", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ jobs: [
      job({ id: "er-claimed", title: "Quadri edit", creativePhase: "PUBLIC_REQUEST", editorState: "CLAIMED", scheduledAt: null }),
      job({ id: "er-cancelled", title: "Withdrawn edit", creativePhase: "PUBLIC_REQUEST", editorState: "CANCELLED", scheduledAt: null, editor: null }),
    ], total: 2 }));
    render(<AdminEditJobQueue />);
    await waitFor(() => expect(screen.getByText("Quadri edit")).toBeInTheDocument());
    expect(within(screen.getByTestId("admin-edit-job-row-er-claimed")).getByText("Claimed by editor")).toBeInTheDocument();
    expect(within(screen.getByTestId("admin-edit-job-row-er-cancelled")).getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getAllByText(/Requested Aug/)).toHaveLength(2);
  });
  it("lists a job with its people, revisions and net edit time", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ jobs: [job()], total: 1 }));

    render(<AdminEditJobQueue />);

    await waitFor(() => {
      expect(screen.getByText("Morning routine cut")).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/edit-jobs");
    // Scope to the row: the filter tabs reuse the same words on purpose.
    const row = within(screen.getByTestId("admin-edit-job-row-p1"));
    expect(row.getByText("Casey")).toBeInTheDocument();
    expect(row.getByText("Sam")).toBeInTheDocument();
    expect(row.getByText("Editing")).toBeInTheDocument();
    // 5,400,000 ms = 90 minutes.
    expect(row.getByText("1h 30m")).toBeInTheDocument();
    expect(screen.getByTestId("admin-edit-jobs-count")).toHaveTextContent("1");
  });

  it("falls back to the email when a person has no name", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        jobs: [job({ creator: { name: null, email: "nn@example.com" }, editor: null })],
        total: 1,
      }),
    );

    render(<AdminEditJobQueue />);

    await waitFor(() => {
      expect(screen.getByText("nn@example.com")).toBeInTheDocument();
    });
  });

  it("labels a handed-off row nobody has started as waiting, whatever its column", async () => {
    // The job is the claim clock, which the route reports as heldReason; the
    // creator may have moved the card to any column (Editing is a label).
    fetchMock.mockResolvedValue(
      jsonResponse({
        jobs: [
          job({
            editorState: "NOT_STARTED",
            editor: null,
            creativePhase: "FILMING",
            heldReason: "Held: this post is with your editor, so Ripple did not publish the raw clips. It will publish once the edited video is back.",
          }),
        ],
        total: 1,
      }),
    );

    render(<AdminEditJobQueue />);

    await waitFor(() => {
      expect(screen.getByText("Waiting for an editor")).toBeInTheDocument();
    });
  });

  it("marks a held row so an admin can see the post is not publishing", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        jobs: [job({ editorState: "DONE", heldReason: "Held: your editor sent a finished video back" })],
        total: 1,
      }),
    );

    render(<AdminEditJobQueue />);

    await waitFor(() => {
      expect(screen.getByText("On hold, not publishing yet")).toBeInTheDocument();
    });
    const row = within(screen.getByTestId("admin-edit-job-row-p1"));
    expect(row.getByText("Delivered")).toBeInTheDocument();
  });

  it("shows a friendly empty state, not a crash", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ jobs: [], total: 0 }));

    render(<AdminEditJobQueue />);

    await waitFor(() => {
      expect(screen.getByTestId("admin-edit-jobs-empty")).toBeInTheDocument();
    });
  });

  it("refetches with the chosen status filter", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ jobs: [], total: 0 }));

    render(<AdminEditJobQueue />);
    await waitFor(() => {
      expect(screen.getByTestId("admin-edit-jobs-empty")).toBeInTheDocument();
    });

    await userEvent.click(screen.getByRole("tab", { name: "Delivered" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/admin/edit-jobs?status=DELIVERED");
    });
  });

  it("surfaces the server error message on a non-2xx response", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "Forbidden" }, 403));

    render(<AdminEditJobQueue />);

    await waitFor(() => {
      expect(screen.getByText("Forbidden")).toBeInTheDocument();
    });
  });

  it("renders no button that could change a job — the queue is read only", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ jobs: [job()], total: 1 }));

    render(<AdminEditJobQueue />);
    await waitFor(() => {
      expect(screen.getByText("Morning routine cut")).toBeInTheDocument();
    });

    // The filter tabs carry role="tab"; nothing else here is clickable, so a
    // plain button appearing in this component means an action was added.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getAllByRole("tab")).toHaveLength(4);
  });
});
