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
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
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

/** Same, plus a button that re-triggers the hook's `refresh` on demand. */
function RefreshableHarness({ campaignId }: { campaignId: string }) {
  const { tags, setTags, readOnly, editState, refresh } = useRefreshTags(campaignId);
  return (
    <div>
      <span data-testid="edit-state">{editState}</span>
      <button data-testid="do-refresh" onClick={() => void refresh()}>
        refresh
      </button>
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

/**
 * F4 STICKINESS: once "editable", a LATER refresh that pends / rejects / returns
 * non-OK / flips to read-only must reset the permission to "unknown" (or
 * "readonly") IMMEDIATELY and keep the control hidden — it must not stay
 * editable off a stale earlier success.
 */
describe("useRefreshTags — editable does NOT stick across a re-refresh (F4)", () => {
  /** A tags responder that reads a mutable `phase` so a test can flip it. */
  function routeTagsPhased(getPhase: () => () => Promise<Response>) {
    fetchMock.mockImplementation((url: unknown) => {
      if (typeof url === "string" && url.startsWith("/api/refresh/tags/assignments")) {
        return okJson({ assignments: {} });
      }
      if (typeof url === "string" && url.startsWith("/api/refresh/tags")) {
        return getPhase()();
      }
      return okJson({});
    });
  }

  async function renderEditableThenRefreshWith(next: () => Promise<Response>) {
    let phase: () => Promise<Response> = () => okJson({ tags: [] }); // editable
    routeTagsPhased(() => phase);
    render(<RefreshableHarness campaignId="camp-1" />);
    // Reach the editable baseline.
    expect(await screen.findByPlaceholderText("New tag name")).toBeTruthy();
    expect(screen.getByTestId("edit-state")).toHaveTextContent("editable");
    // Flip the responder, then re-trigger refresh.
    phase = next;
    fireEvent.click(screen.getByTestId("do-refresh"));
  }

  it("editable → pending refresh: hides the control immediately (resets to unknown)", async () => {
    await renderEditableThenRefreshWith(never);
    // The reset happens synchronously at refresh start — no confirmation yet.
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("unknown"),
    );
    expect(createControlVisible()).toBe(false);
  });

  it("editable → non-OK refresh: control stays hidden (unknown)", async () => {
    await renderEditableThenRefreshWith(() => nonOk(503));
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("unknown"),
    );
    expect(createControlVisible()).toBe(false);
  });

  it("editable → rejected refresh: control stays hidden (unknown)", async () => {
    await renderEditableThenRefreshWith(() => Promise.reject(new Error("down")));
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("unknown"),
    );
    expect(createControlVisible()).toBe(false);
  });

  it("editable → read-only refresh (View-as started mid-session): control hides", async () => {
    await renderEditableThenRefreshWith(() => okJson({ tags: [], readOnly: true }));
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("readonly"),
    );
    expect(createControlVisible()).toBe(false);
  });
});

/**
 * F4 OUT-OF-ORDER: a slow EARLIER refresh that resolves editable AFTER a newer
 * refresh has already resolved read-only must NOT resurrect the editable control.
 */
describe("useRefreshTags — stale out-of-order response is ignored (F4)", () => {
  it("a late editable response does not override a newer read-only result", async () => {
    // First call: an editable response deferred until we release it.
    // Second call: an immediate read-only response.
    let releaseFirst: (r: Response) => void = () => {};
    let call = 0;
    fetchMock.mockImplementation((url: unknown) => {
      if (typeof url === "string" && url.startsWith("/api/refresh/tags/assignments")) {
        return okJson({ assignments: {} });
      }
      if (typeof url === "string" && url.startsWith("/api/refresh/tags")) {
        call += 1;
        if (call === 1) {
          return new Promise<Response>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return okJson({ tags: [], readOnly: true });
      }
      return okJson({});
    });

    render(<RefreshableHarness campaignId="camp-1" />);
    // Mount fired refresh #1 (pending). Trigger refresh #2 which resolves first.
    fireEvent.click(screen.getByTestId("do-refresh"));
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("readonly"),
    );
    // Now release the STALE first response as editable — it must be ignored.
    releaseFirst({
      ok: true,
      json: () => Promise.resolve({ tags: [], readOnly: false }),
    } as Response);
    // Give the microtask queue a chance; state must remain readonly/hidden.
    await Promise.resolve();
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("readonly"),
    );
    expect(screen.queryByPlaceholderText("New tag name")).toBeNull();
  });
});

/**
 * F4-r4 (directive D): when `campaignId` goes EMPTY, the hook's early return must
 * FIRST bump the request token + reset editState to "unknown" — otherwise a still
 * in-flight request from the PREVIOUS (non-empty) campaignId resolves editable and
 * resurrects the mutation controls, because the early return never superseded it.
 */
describe("useRefreshTags — empty campaignId supersedes an in-flight request (F4-r4)", () => {
  it("a late editable response from the PREVIOUS campaignId is dropped after campaignId goes empty; controls stay hidden", async () => {
    let releaseFirst: (r: Response) => void = () => {};
    let tagsCall = 0;
    fetchMock.mockImplementation((url: unknown) => {
      if (typeof url === "string" && url.startsWith("/api/refresh/tags/assignments")) {
        return okJson({ assignments: {} });
      }
      if (typeof url === "string" && url.startsWith("/api/refresh/tags")) {
        tagsCall += 1;
        // camp-1's tags request is DEFERRED so it is still in flight when the id
        // goes empty.
        return new Promise<Response>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return okJson({});
    });

    const { rerender } = render(<RefreshableHarness campaignId="camp-1" />);
    // Mount fired refresh #1 for camp-1 (pending → editState unknown).
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByTestId("edit-state")).toHaveTextContent("unknown");
    expect(tagsCall).toBe(1);

    // campaignId → empty. The hook's refresh early-returns, but must first bump the
    // token + reset to unknown (fail closed). No new tags fetch fires.
    rerender(<RefreshableHarness campaignId="" />);
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("unknown"),
    );
    expect(tagsCall).toBe(1); // empty id issued no new request

    // Release the STALE camp-1 response as editable — the token check must DROP it.
    releaseFirst({
      ok: true,
      json: () => Promise.resolve({ tags: [], readOnly: false }),
    } as Response);
    await Promise.resolve();
    // State stays "unknown"; the create control never reappears.
    await waitFor(() =>
      expect(screen.getByTestId("edit-state")).toHaveTextContent("unknown"),
    );
    expect(screen.queryByPlaceholderText("New tag name")).toBeNull();
  });
});
