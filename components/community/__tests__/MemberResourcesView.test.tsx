// @vitest-environment jsdom
/**
 * MemberResourcesView talks to the member URL and never offers
 * Upload / Delete / New folder.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemberResourcesView } from "@/components/community/MemberResourcesView";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("MemberResourcesView", () => {
  it("loads GET /api/community/member/resources and lists a file", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          folderId: null,
          breadcrumbs: [],
          folders: [],
          resources: [
            {
              id: "res-1",
              kind: "LINK",
              title: "Creator Brief",
              url: "https://example.com/brief",
              sizeBytes: null,
              downloadUrl: null,
            },
          ],
        }),
    });
    render(<MemberResourcesView communityId="c-1" />);
    expect(await screen.findByText("Creator Brief")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/community/member/resources?communityId=c-1");
    expect(screen.queryByText("Upload")).toBeNull();
    expect(screen.queryByText("Delete")).toBeNull();
    expect(screen.queryByText("New folder")).toBeNull();
    expect(screen.queryByText("Add link")).toBeNull();
  });

  it("opens a folder via the member URL, not /api/org/resources", async () => {
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u === "/api/community/member/resources?communityId=c-1") {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              folderId: null,
              breadcrumbs: [],
              folders: [
                {
                  id: "fold-1",
                  name: "Brand kit",
                  parentId: null,
                  childFolderCount: 0,
                  resourceCount: 1,
                },
              ],
              resources: [],
            }),
        });
      }
      if (u === "/api/community/member/resources?communityId=c-1&folderId=fold-1") {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              folderId: "fold-1",
              breadcrumbs: [{ id: "fold-1", name: "Brand kit" }],
              folders: [],
              resources: [
                {
                  id: "res-2",
                  kind: "PDF",
                  title: "Rate card",
                  url: null,
                  sizeBytes: 2048,
                  downloadUrl: "https://signed.example/rate.pdf",
                },
              ],
            }),
        });
      }
      return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
    });

    const user = userEvent.setup();
    render(<MemberResourcesView communityId="c-1" />);
    await user.click(await screen.findByText("Brand kit"));
    expect(await screen.findByText("Rate card")).toBeTruthy();
    expect(
      fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/org/resources")),
    ).toBe(false);
  });
});
