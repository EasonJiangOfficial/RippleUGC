// @vitest-environment jsdom
/**
 * CreatorEditorRoster — the dead "show creators editor stats" card.
 *
 * The component already fetched GET /api/creator/editors. This file pins
 * that it now also RENDERS: assigned editors, queue depth, and that an
 * empty/failed roster stays off the page (solo creators see nothing).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CreatorEditorRoster } from "@/components/editor/CreatorEditorRoster";

function okJson(body: unknown, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response);
}

const roster = {
  orgs: [
    {
      orgId: "org-1",
      orgName: "Acme Studio",
      preferredEditorUserId: "ed-1",
      editors: [
        {
          userId: "ed-1",
          name: "Ada Editor",
          email: "ada@example.com",
          pendingEdits: 4,
          yourPendingEdits: 2,
          avgEditMs: 1_800_000,
          assignedToYou: true,
        },
        {
          userId: "ed-2",
          name: null,
          email: "sam@example.com",
          pendingEdits: 1,
          yourPendingEdits: 0,
          avgEditMs: null,
          assignedToYou: false,
        },
      ],
    },
  ],
};

describe("CreatorEditorRoster", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders org editors from GET /api/creator/editors?period=30d", async () => {
    vi.mocked(fetch).mockResolvedValue(await okJson(roster));

    render(<CreatorEditorRoster />);

    expect(await screen.findByTestId("creator-editor-roster")).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith("/api/creator/editors?period=30d");
    expect(screen.getByText("Your editors")).toBeTruthy();
    expect(screen.getByText("Acme Studio")).toBeTruthy();
    expect(screen.getByText("Ada Editor")).toBeTruthy();
    expect(screen.getByText("sam@example.com")).toBeTruthy();
    const assigned = screen.getByText("Assigned to you");
    expect(assigned).toBeTruthy();
    expect(assigned.className).toContain("bg-[var(--color-success)]/10");
    expect(assigned.className).toContain("text-[var(--color-success)]");
    expect(screen.getByText("4 in queue")).toBeTruthy();
    const yours = screen.getByText("2 yours");
    expect(yours).toBeTruthy();
    expect(yours.className).toContain("text-[var(--color-warning)]");
    expect(screen.getByText("30m avg")).toBeTruthy();
  });

  it("renders nothing when the creator has no org editors", async () => {
    vi.mocked(fetch).mockResolvedValue(await okJson({ orgs: [] }));

    const { container } = render(<CreatorEditorRoster />);

    await waitFor(() => {
      expect(fetch).toHaveBeenCalled();
    });
    expect(screen.queryByTestId("creator-editor-roster")).toBeNull();
    expect(screen.queryByText("Your editors")).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the roster endpoint refuses the session", async () => {
    vi.mocked(fetch).mockResolvedValue(await okJson({ error: "Forbidden" }, 403));

    const { container } = render(<CreatorEditorRoster />);

    await waitFor(() => {
      expect(fetch).toHaveBeenCalled();
    });
    expect(screen.queryByTestId("creator-editor-roster")).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });
});
