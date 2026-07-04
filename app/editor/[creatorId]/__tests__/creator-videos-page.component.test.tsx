// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useParams: () => ({ creatorId: "cA" }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import EditorCreatorVideosPage from "../page";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EditorCreatorVideosPage", () => {
  it("fetches the assignment-scoped endpoint for the routed creatorId", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        student: { id: "cA", name: "Ann", email: "a@x.com" },
        videos: [],
      }),
    );

    render(<EditorCreatorVideosPage />);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/editor/creators/cA/videos"),
    );
  });

  it("renders a start-editing control for NOT_STARTED videos", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        student: { id: "cA", name: "Ann", email: "a@x.com" },
        videos: [
          {
            id: "post-1",
            description: "caption",
            script: null,
            editorState: "NOT_STARTED",
            scheduledAt: "2026-07-03T00:00:00.000Z",
            campaign: null,
            video: null,
          },
        ],
      }),
    );

    render(<EditorCreatorVideosPage />);

    expect(await screen.findByText("Ann")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /start editing/i }),
    ).toBeInTheDocument();
  });

  it("surfaces not-assigned message on 404", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "Student not found" }));

    render(<EditorCreatorVideosPage />);

    expect(
      await screen.findByText(/isn't assigned to you/i),
    ).toBeInTheDocument();
  });
});
