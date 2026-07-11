// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("next/navigation", () => ({
  useParams: () => ({ creatorId: "cA" }),
}));

vi.mock("@/components/posts/PlannerViewerBoard", () => ({
  PlannerViewerBoard: ({ dataEndpoint }: { dataEndpoint: string }) => (
    <div data-testid="planner-board" data-endpoint={dataEndpoint} />
  ),
}));

import EditorStudentPlannerPage from "../page";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

// The page now renders <DriveFoldersCard>, which uses useToast() — a real
// ToastProvider must wrap it exactly as the app root (AppLayout) does in prod.
function renderPage() {
  return render(
    <ToastProvider>
      <EditorStudentPlannerPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EditorStudentPlannerPage", () => {
  it("loads the student head and mounts the scoped planner board", async () => {
    // Route by URL: the videos endpoint returns the student head; the new
    // drive-watch endpoint returns an empty config list.
    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/drive-watch")) {
        return Promise.resolve(jsonResponse(200, { configs: [] }));
      }
      return Promise.resolve(
        jsonResponse(200, {
          student: { id: "cA", name: "Ann", email: "a@x.com" },
          videos: [],
        }),
      );
    });

    renderPage();

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/editor/creators/cA/videos"),
    );
    expect(await screen.findByText("Ann")).toBeInTheDocument();
    const board = screen.getByTestId("planner-board");
    expect(board).toHaveAttribute(
      "data-endpoint",
      "/api/editor/planner?creatorId=cA",
    );
  });

  it("surfaces not-assigned message on 404", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "Student not found" }));

    renderPage();

    expect(
      await screen.findByText(/isn't assigned to you/i),
    ).toBeInTheDocument();
  });
});
