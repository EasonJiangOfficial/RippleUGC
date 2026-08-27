// @vitest-environment jsdom
/**
 * components/editor/__tests__/EditorOrgsView.join-by-code.component.test.tsx
 *
 * Owner, 2026-08-14: "for joining teach on commuity or brand side theres
 * usually a code, there should be a spot on this editor page for you to
 * enter hte team code to join". Before this, /editor/orgs was
 * browse-and-apply ONLY — with no org opted in, a brand-new editor holding a
 * valid team code had no way in at all.
 *
 * Rendered, not described: proves the code field is present and usable, and
 * that a valid submission calls POST /api/editor/orgs/join-by-code and
 * surfaces the join. ⚠️ NO NETWORK — fetch is stubbed.
 *
 * ⚠️ RE-EXPRESSED, NOT WEAKENED, 2026-08-27. Owner: *"get rid of this on the
 * join team page, there is no such thing as an open org"*. Four assertions
 * here used to wait on the browse list's "No orgs are open right now" empty
 * state as their render barrier. That empty state — and the whole browse half
 * — is gone, so each one now asserts the STRONGER fact the deletion created:
 * join-by-code is the ONLY path on this page, and nothing fetches
 * /api/editor/orgs any more. Nothing was dropped; the barrier moved from a
 * string that no longer exists to the invariant it was standing in for.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { EditorOrgsView } from "@/components/editor/EditorOrgsView";

function mockFetchSequence(handlers: Record<string, () => Promise<Response> | Response>) {
  global.fetch = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    for (const [prefix, handler] of Object.entries(handlers)) {
      if (url.includes(prefix)) return Promise.resolve(handler());
    }
    if (url.includes("/api/team-invite/")) {
      return Promise.resolve(
        jsonRes({
          valid: true,
          reason: null,
          role: "EDITOR",
          orgName: "Acme",
          orgKind: "BRAND",
          editorsMayWorkOutside: true,
        }),
      );
    }
    throw new Error(`Unhandled fetch: ${url}`);
  }) as unknown as typeof fetch;
}

function jsonRes(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("EditorOrgsView — join by code", () => {
  it("renders and accepts input; the browse half no longer exists", async () => {
    mockFetchSequence({
      "/api/editor/orgs?": () => jsonRes({ orgs: [], hasMore: false }),
    });

    render(<EditorOrgsView />);

    // The code field is usable immediately, before the (empty) browse list
    // even finishes loading.
    const input = screen.getByLabelText("Team code");
    fireEvent.change(input, { target: { value: "abc123code" } });
    expect(input).toHaveValue("abc123code");

    // The browse half is deleted: no empty state, no org cards, no "Load
    // more", and — the load-bearing half — NO fetch of /api/editor/orgs at all.
    expect(screen.queryByText("No orgs are open right now")).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/editor/orgs?")),
    ).toHaveLength(0);
    // Still there and still usable — join-by-code is the whole page.
    expect(screen.getByLabelText("Team code")).toHaveValue("abc123code");
  });

  it("valid code: posts to join-by-code and shows the joined org", async () => {
    mockFetchSequence({
      "/api/editor/orgs?": () => jsonRes({ orgs: [], hasMore: false }),
      "/api/editor/orgs/join-by-code": () =>
        jsonRes({ org: { orgName: "Acme Creators", role: "EDITOR" } }),
    });

    render(<EditorOrgsView />);
    // Join-by-code is the only path on this page (owner, 2026-08-27: "there is
    // no such thing as an open org"), so it is usable on first paint with no
    // list to wait for.
    expect(screen.queryByText("No orgs are open right now")).toBeNull();

    fireEvent.change(screen.getByLabelText("Team code"), {
      target: { value: "valid-token-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Join" }));

    await waitFor(() => screen.getByText(/You've joined/));
    expect(screen.getByText("Acme Creators")).toBeInTheDocument();
    // Cleared after a successful join.
    expect(screen.getByLabelText("Team code")).toHaveValue("");

    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    const joinCall = fetchMock.mock.calls.find((c) =>
      String(c[0]).includes("/api/editor/orgs/join-by-code"),
    );
    expect(joinCall).toBeTruthy();
    expect(JSON.parse((joinCall![1] as RequestInit).body as string)).toEqual({
      code: "valid-token-123",
    });
  });

  it("invalid code: shows a non-leaky refusal, does not clear the input", async () => {
    mockFetchSequence({
      "/api/editor/orgs?": () => jsonRes({ orgs: [], hasMore: false }),
      "/api/editor/orgs/join-by-code": () => jsonRes({ error: "invalid_code" }, 404),
    });

    render(<EditorOrgsView />);
    // Join-by-code is the only path on this page (owner, 2026-08-27: "there is
    // no such thing as an open org"), so it is usable on first paint with no
    // list to wait for.
    expect(screen.queryByText("No orgs are open right now")).toBeNull();

    fireEvent.change(screen.getByLabelText("Team code"), {
      target: { value: "bogus" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Join" }));

    await waitFor(() => screen.getByText(/That code isn't valid/));
    expect(screen.getByLabelText("Team code")).toHaveValue("bogus");
  });

  it("cross-org conflict: surfaces the one-seat message from the server", async () => {
    mockFetchSequence({
      "/api/editor/orgs?": () => jsonRes({ orgs: [], hasMore: false }),
      "/api/editor/orgs/join-by-code": () =>
        jsonRes({ error: "cross_org_staff_conflict" }, 409),
    });

    render(<EditorOrgsView />);
    // Join-by-code is the only path on this page (owner, 2026-08-27: "there is
    // no such thing as an open org"), so it is usable on first paint with no
    // list to wait for.
    expect(screen.queryByText("No orgs are open right now")).toBeNull();

    fireEvent.change(screen.getByLabelText("Team code"), {
      target: { value: "some-code" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Join" }));

    await waitFor(() => screen.getByText(/already have a seat on another Ripple team/));
  });
});
