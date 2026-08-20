// @vitest-environment jsdom
/**
 * "Request changes" — REQUEST_REVISION was a valid FootageAction with a full
 * server transition and ZERO .tsx callers, so a creator who disliked the cut
 * could only accept it or discard it. Only a VA could send work back.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  vi.stubGlobal("fetch", fetchMock);
});

function renderCard(onRevisionRequested = vi.fn()) {
  render(
    <ToastProvider>
      <EditorDeliveryCard
        postId="p1"
        editedVideo={{ id: "cut-1", filename: "final.mp4" }}
        editedVideoUrl={null}
        currentVideoId="raw-1"
        onRevisionRequested={onRevisionRequested}
      />
    </ToastProvider>,
  );
  return onRevisionRequested;
}

describe("EditorDeliveryCard — request changes", () => {
  it("offers the control beside accept and keep-mine", () => {
    renderCard();
    expect(screen.getByTestId("editor-delivery-use")).toBeTruthy();
    expect(screen.getByTestId("editor-delivery-request-changes")).toBeTruthy();
    expect(screen.getByTestId("editor-delivery-keep-original")).toBeTruthy();
  });

  it("sends REQUEST_REVISION with the creator's note", async () => {
    const onRevisionRequested = renderCard();
    await userEvent.click(screen.getByTestId("editor-delivery-request-changes"));
    await userEvent.type(
      screen.getByTestId("editor-delivery-revision-note"),
      "Recut the hook",
    );
    await userEvent.click(screen.getByTestId("editor-delivery-send-revision"));

    await waitFor(() => expect(onRevisionRequested).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/posts/p1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({
      footageAction: "REQUEST_REVISION",
      revisionNote: "Recut the hook",
    });
    expect(screen.getByTestId("editor-delivery-sent-back")).toBeTruthy();
  });

  it("does not require a note", async () => {
    renderCard();
    await userEvent.click(screen.getByTestId("editor-delivery-request-changes"));
    await userEvent.click(screen.getByTestId("editor-delivery-send-revision"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      footageAction: "REQUEST_REVISION",
    });
  });
});
