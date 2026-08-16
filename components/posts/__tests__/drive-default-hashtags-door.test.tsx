// @vitest-environment jsdom
/**
 * U1 — "set hashtags where the Drive user actually is".
 *
 * A paying creator who auto-posts from Drive could not reach the one value
 * every one of his videos inherits: the only editor for
 * `Campaign.defaultHashtags` was a collapsed prompt inside the planner's
 * per-post composer, which that creator never opens.
 *
 * What is pinned here is the CONTRACT, not the pixels:
 *   1. the Drive door renders expanded and seeded with the saved value;
 *   2. it PATCHes the SAME /api/campaigns/[id] `defaultHashtags` field the
 *      planner door writes — one source of truth, two doors;
 *   3. it refuses to submit when nothing changed (an always-mounted Save on an
 *      empty box otherwise PATCHes null over null);
 *   4. emptying a set value CLEARS it (sends null), which door 1 cannot do.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SetDefaultHashtagsPrompt } from "@/components/posts/SetDefaultHashtagsPrompt";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

function lastPatchBody(fetchMock: ReturnType<typeof vi.fn>) {
  const call = fetchMock.mock.calls.at(-1);
  return JSON.parse((call![1] as RequestInit).body as string);
}

describe("Drive door — Campaign.defaultHashtags", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders EXPANDED and seeded — no collapsed link to find first", () => {
    render(
      <SetDefaultHashtagsPrompt
        campaignId="camp-1"
        campaignName="Sleep Gummies"
        alwaysOpen
        initialValue="#sleep #ugc"
        onSaved={vi.fn()}
      />,
    );
    // The planner door's collapsed link must NOT be what the Drive user meets.
    expect(
      screen.queryByTestId("set-default-hashtags-prompt"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("set-default-hashtags-input")).toHaveValue(
      "#sleep #ugc",
    );
  });

  it("writes the SAME campaign field the planner door writes", async () => {
    const onSaved = vi.fn();
    render(
      <SetDefaultHashtagsPrompt
        campaignId="camp-1"
        campaignName="Sleep Gummies"
        alwaysOpen
        initialValue=""
        onSaved={onSaved}
      />,
    );
    fireEvent.change(screen.getByTestId("set-default-hashtags-input"), {
      target: { value: "#sleep #ugc" },
    });
    fireEvent.click(screen.getByTestId("set-default-hashtags-save"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls.at(-1)![0]).toBe("/api/campaigns/camp-1");
    expect((fetchMock.mock.calls.at(-1)![1] as RequestInit).method).toBe(
      "PATCH",
    );
    expect(lastPatchBody(fetchMock)).toEqual({ defaultHashtags: "#sleep #ugc" });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("#sleep #ugc"));
  });

  it("will not PATCH when nothing changed", () => {
    render(
      <SetDefaultHashtagsPrompt
        campaignId="camp-1"
        campaignName="Sleep Gummies"
        alwaysOpen
        initialValue="#sleep"
        onSaved={vi.fn()}
      />,
    );
    const save = screen.getByTestId("set-default-hashtags-save");
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("clears a saved value by sending null", async () => {
    render(
      <SetDefaultHashtagsPrompt
        campaignId="camp-1"
        campaignName="Sleep Gummies"
        alwaysOpen
        initialValue="#sleep"
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByTestId("set-default-hashtags-input"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("set-default-hashtags-save"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(lastPatchBody(fetchMock)).toEqual({ defaultHashtags: null });
  });

  it("planner door is unchanged — still collapsed, still add-only", () => {
    render(
      <SetDefaultHashtagsPrompt
        campaignId="camp-1"
        campaignName="Sleep Gummies"
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByTestId("set-default-hashtags-prompt")).toBeInTheDocument();
    expect(
      screen.queryByTestId("set-default-hashtags-input"),
    ).not.toBeInTheDocument();
  });
});
