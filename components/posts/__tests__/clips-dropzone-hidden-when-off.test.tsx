// @vitest-environment jsdom
/**
 * Owner, 2026-08-20: *"if this is off you shouldnt be allowed to upload clips
 * that should disapear"*.
 *
 * With "Send these to my editor" OFF the uploader must not be offered. What
 * must NOT disappear with it:
 *   · the toggle, which lives inside this same card, so hiding it would leave
 *     no way to turn sending back on;
 *   · files already attached, with their Remove control, because taking them
 *     off screen reads as data loss.
 *
 * The final-video hide from #1392 is a separate gate one level up
 * (`hasFinalVideo` in RawClipsArea) and is re-pinned here so a change to this
 * panel cannot quietly re-open that block on a finished post.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ClipsHandoffPanel } from "@/components/posts/ClipsHandoffPanel";
import { hasFinalVideo } from "@/components/posts/RawClipsArea";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

const STORED_ASSET = {
  id: "asset-1",
  filename: "beach-take-3.mp4",
  kind: "VIDEO",
  sizeBytes: 1024 * 1024,
  uploadedAt: "2026-08-19T10:00:00.000Z",
};

function stubServer(assets: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/edit-assets")) {
        return { ok: true, json: async () => ({ assets }) };
      }
      return {
        ok: true,
        json: async () => ({
          orgs: [],
          autoEditing: { enabled: true },
          sendClips: {
            allowed: true,
            hasAssignedEditor: true,
            editorName: "Sam",
            label: "Send clips to Sam",
            editors: [{ userId: "ed-sam", name: "Sam", brandId: "brand-a" }],
            defaultEditorUserId: "ed-sam",
          },
        }),
      };
    }),
  );
}

function mount() {
  return render(
    <ClipsHandoffPanel postId="p1">
      <button data-testid="send-control">Send clips to Sam</button>
    </ClipsHandoffPanel>,
  );
}

/** The toggle is a role="switch" button; one click flips it. */
async function turnOff() {
  const toggle = await screen.findByTestId("send-to-editor-toggle");
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(toggle.getAttribute("aria-checked")).toBe("false"),
  );
  return toggle;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("the uploader follows the send-to-editor toggle", () => {
  it("ON (the default) offers the drop zone and the file picker", async () => {
    stubServer([]);
    mount();
    expect(await screen.findByTestId("clips-dropzone")).toBeTruthy();
    expect(screen.getByTestId("clips-file-input")).toBeTruthy();
    expect(screen.getByText("Choose multiple files")).toBeTruthy();
  });

  it("OFF hides the drop zone, the picker and its helper copy", async () => {
    stubServer([]);
    mount();
    await screen.findByTestId("clips-dropzone");
    await turnOff();
    expect(screen.queryByTestId("clips-dropzone")).toBeNull();
    expect(screen.queryByTestId("clips-file-input")).toBeNull();
    expect(screen.queryByText("Choose multiple files")).toBeNull();
    expect(screen.queryByText("Drag your files here")).toBeNull();
  });

  it("OFF keeps the toggle itself, so sending can be turned back on", async () => {
    stubServer([]);
    mount();
    const toggle = await turnOff();
    expect(screen.getByTestId("send-to-editor-toggle")).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.queryByTestId("clips-dropzone")).not.toBeNull(),
    );
  });

  it("OFF explains that turning it on is how footage reaches the editor", async () => {
    stubServer([]);
    mount();
    await turnOff();
    const note = await screen.findByTestId("clips-handoff-off-note");
    expect(note.textContent).toMatch(/Turn sending on/);
    // The old copy described an upload that is no longer possible.
    expect(note.textContent).not.toMatch(/as your own footage/);
    // No em dashes in anything a creator reads.
    expect(note.textContent).not.toMatch(/—/);
  });

  it("keeps already-attached files, with Remove, in BOTH states", async () => {
    stubServer([STORED_ASSET]);
    mount();
    expect(await screen.findByText(STORED_ASSET.filename)).toBeTruthy();
    expect(screen.getByTestId("clips-asset-remove")).toBeTruthy();

    await turnOff();
    expect(screen.getByText(STORED_ASSET.filename)).toBeTruthy();
    expect(screen.getByTestId("clips-asset-remove")).toBeTruthy();
    expect(screen.getByTestId("clips-total-bytes")).toBeTruthy();
    // ...and the uploader is still gone even with files present.
    expect(screen.queryByTestId("clips-dropzone")).toBeNull();
  });

  it("hides the send control while OFF, as it did before", async () => {
    stubServer([]);
    mount();
    expect(await screen.findByTestId("send-control")).toBeTruthy();
    await turnOff();
    expect(screen.queryByTestId("send-control")).toBeNull();
  });
});

describe("#1392 final-video hide is untouched", () => {
  it("a post that accepted its cut is final; one still at an editor is not", () => {
    expect(hasFinalVideo({ creativePhase: "SCHEDULED", videoId: "v1" })).toBe(
      true,
    );
    // "At an editor" is the named job's clock, not the Editing column
    // (owner, 2026-10-13).
    expect(
      hasFinalVideo({ creativePhase: "EDITING", videoId: "v1", editClaimDueAt: "2099-01-01T00:00:00.000Z" }),
    ).toBe(false);
    expect(
      hasFinalVideo({
        creativePhase: "FEEDBACK",
        videoId: "v1",
        editedVideoId: "v2",
      }),
    ).toBe(false);
    expect(hasFinalVideo({ creativePhase: "FILMING", videoId: null })).toBe(
      false,
    );
  });
});

describe("showSendToggle={false}: the Editing page, where the hand-off is the whole page", () => {
  // Owner, 2026-09-28: "This page is literally meant for editing. Why is there
  // a toggle to send to the editor? ... Remove the toggle and just have it on."
  it("renders no switch, and the uploader and send control are simply on", async () => {
    stubServer([]);
    render(
      <ClipsHandoffPanel postId="p1" showSendToggle={false}>
        <button data-testid="send-control">Send clips to Sam</button>
      </ClipsHandoffPanel>,
    );
    expect(await screen.findByTestId("clips-dropzone")).toBeTruthy();
    expect(screen.getByTestId("send-control")).toBeTruthy();
    expect(screen.queryByTestId("send-to-editor-toggle")).toBeNull();
  });

  it("the default still shows the switch, for the post page and the planner", async () => {
    stubServer([]);
    mount();
    expect(await screen.findByTestId("send-to-editor-toggle")).toBeTruthy();
  });
});
