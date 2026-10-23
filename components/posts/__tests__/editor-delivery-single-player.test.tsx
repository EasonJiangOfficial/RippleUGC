// @vitest-environment jsdom
/**
 * The accepted cut plays ONCE.
 *
 * Owner, 2026-10-16: *"this formatting is kinda weird"*. On a scheduled post
 * the slideout played the cut inside the green delivery card AND, right below
 * it, in the post's own video player. Once the cut IS the post's video, a host
 * that plays the post's video gets the card's plain "in use" line only. A host
 * with no player of its own keeps the card's player.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

const CUT = { id: "cut-1", filename: "eason-higgsfield.mp4" };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      String(url).endsWith("/deliveries")
        ? { ok: true, json: async () => ({ deliveries: [] }) }
        : { ok: true, json: async () => ({ request: null }) },
    ),
  );
});

function renderCard(props: { currentVideoId: string | null; hostPlaysVideo?: boolean }) {
  return render(
    <ToastProvider>
      <EditorDeliveryCard
        postId="post-1"
        editedVideo={CUT}
        editedVideoUrl="https://cdn.example.com/cut-1.mp4"
        currentVideoId={props.currentVideoId}
        hostPlaysVideo={props.hostPlaysVideo}
      />
    </ToastProvider>,
  );
}

describe("EditorDeliveryCard: one player for the accepted cut", () => {
  it("in use, on a host that plays the post's video: the line, no second player", () => {
    renderCard({ currentVideoId: CUT.id, hostPlaysVideo: true });
    expect(screen.getByTestId("editor-delivery-in-use")).toBeInTheDocument();
    expect(screen.queryByTestId("editor-delivery-preview")).not.toBeInTheDocument();
  });

  it("in use, on a host with no player (blank draft, editing queue): the card keeps its player", () => {
    renderCard({ currentVideoId: CUT.id });
    expect(screen.getByTestId("editor-delivery-in-use")).toBeInTheDocument();
    expect(screen.getByTestId("editor-delivery-preview")).toBeInTheDocument();
  });

  it("not in use yet: the card plays the cut so it can be judged next to the original", () => {
    renderCard({ currentVideoId: "my-original", hostPlaysVideo: true });
    expect(screen.getByTestId("editor-delivery-use")).toBeInTheDocument();
    expect(screen.getByTestId("editor-delivery-preview")).toBeInTheDocument();
  });
});
