// @vitest-environment jsdom
/**
 * InspirationTagManager + useRefreshTags — the read-only flag must FAIL CLOSED
 * (codex F5). Under a "View as" session every tag mutation 403s at the
 * middleware; the create/refresh/delete controls must therefore stay HIDDEN
 * until an EXPLICIT editable confirmation ({ readOnly: false } — i.e. a genuine
 * 200 tags response NOT flagged read-only). While the request is pending, or if
 * it rejects / returns non-OK, the control must NOT render (the previous boolean
 * started `false`, so it rendered a clickable-but-dead create form during load
 * and on error).
 *
 * The manager's "New tag name" input / "Add" button is the mutation control.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import {
  useRefreshTags,
  InspirationTagManager,
} from "@/components/campaigns/InspirationSourceTags";

/** Renders the manager wired to the real hook (the integration under test). */
function Harness({ campaignId }: { campaignId: string }) {
  const { tags, setTags, readOnly, editState } = useRefreshTags(campaignId);
  return (
    <div>
      <span data-testid="edit-state">{editState}</span>
      <InspirationTagManager
        tags={tags}
        onTagsChange={setTags}
        readOnly={readOnly}
      />
    </div>
  );
}

const fetchMock = vi.fn();

function okJson(body: unknown): Promise<Response> {
  return Promise.resolve({
    ok: true,
    json: () => Promise.resolve(body),
  } as Response);
}
function nonOk(status = 500): Promise<Response> {
  return Promise.resolve({
    ok: false,
    status,
    json: () => Promise.resolve({}),
  } as Response);
}
function never(): Promise<Response> {
  return new Promise<Response>(() => {
    /* never resolves — simulates a pending / throttled request */
  });
}

/**
 * Route the two calls the hook makes. The assignments prefix is checked FIRST
 * (it is a longer prefix of the same base path) and always resolves OK, so ONLY
 * the tags response varies per test.
 */
function routeTags(tagsResponse: () => Promise<Response>) {
  fetchMock.mockImplementation((url: unknown) => {
    if (
      typeof url === "string" &&
      url.startsWith("/api/refresh/tags/assignments")
    ) {
      return okJson({ assignments: {} });
    }
    if (typeof url === "string" && url.startsWith("/api/refresh/tags")) {
      return tagsResponse();
    }
    return okJson({});
  });
}

function createControlVisible(): boolean {
  return screen.queryByPlaceholderText("New tag name") !== null;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("InspirationTagManager — read-only flag fails closed (F5)", () => {
  it("shows the create control ONLY after an explicit editable ({ readOnly: false }) confirmation", async () => {
    routeTags(() => okJson({ tags: [] })); // a normal 200, NOT flagged read-only
    render(<Harness campaignId="camp-1" />);

    // Positive control: the create input appears once the editable response lands.
    expect(await screen.findByPlaceholderText("New tag name")).toBeTruthy();
    expect(screen.getByTestId("edit-state")).toHaveTextContent("editable");
    expect(screen.getByRole("button", { name: /add/i })).toBeTruthy();
  });

  it("keeps the create control HIDDEN while the tags request is pending", async () => {
    routeTags(never); // tags never resolves → editState stays "unknown"
    render(<Harness campaignId="camp-1" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // Never resolved → no editable confirmation → control stays hidden.
    expect(screen.getByTestId("edit-state")).toHaveTextContent("unknown");
    expect(createControlVisible()).toBe(false);
  });

  it("keeps the create control HIDDEN when the tags request rejects", async () => {
    routeTags(() => Promise.reject(new Error("network down")));
    render(<Harness campaignId="camp-1" />);

    // Let the rejection settle through Promise.all + the catch block.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("unknown"),
    );
    expect(createControlVisible()).toBe(false);
  });

  it("keeps the create control HIDDEN when the tags request returns non-OK", async () => {
    routeTags(() => nonOk(500));
    render(<Harness campaignId="camp-1" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("unknown"),
    );
    // A non-OK tags response never sets editState → fail closed.
    expect(createControlVisible()).toBe(false);
  });

  it("keeps the create control HIDDEN under a read-only View-as session ({ readOnly: true })", async () => {
    routeTags(() => okJson({ tags: [], readOnly: true }));
    render(<Harness campaignId="camp-1" />);

    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("readonly"),
    );
    expect(createControlVisible()).toBe(false);
  });
});
