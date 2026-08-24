// @vitest-environment jsdom
/**
 * A dropped file must actually reach the uploader.
 *
 * `clips-dropzone-hidden-when-off.test.tsx` proves the drop zone RENDERS, and
 * `__tests__/components/clips-handoff-panel-mounted.guard.test.ts` proves the
 * panel is mounted on every surface. Neither can see the failure that would
 * leave `PostEditAsset` empty forever: a panel that paints a perfect drop zone
 * and never calls `uploadEditAssetFile`. That gap is why ticket 0b21053a had to
 * be answered by reading production rather than by running the suite.
 *
 * So this pins the one wire between the two: files picked or dropped go to the
 * uploader, with the POST ID, and the stored row comes back on screen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ClipsHandoffPanel } from "@/components/posts/ClipsHandoffPanel";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

const mockUpload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: (...a: unknown[]) => mockUpload(...a),
  deleteEditAsset: vi.fn(),
  isUploadCancelled: () => false,
}));

function stubServer() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("/edit-assets")) {
        return { ok: true, json: async () => ({ assets: [] }) };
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

beforeEach(() => {
  vi.clearAllMocks();
  stubServer();
  mockUpload.mockResolvedValue({
    assetId: "asset-1",
    kind: "VIDEO",
    filename: "beach-take-3.mov",
    sizeBytes: 4_000_000,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("picking a file calls the uploader", () => {
  it("passes the post id and the file, then shows the stored row", async () => {
    render(
      <ClipsHandoffPanel postId="p1">
        <button data-testid="send-control">Send clips to Sam</button>
      </ClipsHandoffPanel>,
    );

    const input = (await screen.findByTestId(
      "clips-file-input",
    )) as HTMLInputElement;
    const file = new File(["x"], "beach take 3.mov", {
      type: "video/quicktime",
    });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
    expect(mockUpload.mock.calls[0][0]).toBe("p1");
    expect(mockUpload.mock.calls[0][1]).toBe(file);

    expect(await screen.findByText("beach-take-3.mov")).toBeTruthy();
  });

  it("does not call the uploader for a type the editor cannot use", async () => {
    render(
      <ClipsHandoffPanel postId="p1">
        <button data-testid="send-control">Send</button>
      </ClipsHandoffPanel>,
    );

    const input = (await screen.findByTestId(
      "clips-file-input",
    )) as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [new File(["x"], "payload.svg", { type: "image/svg+xml" })],
      },
    });

    await screen.findByText(/not a type your editor can use/);
    expect(mockUpload).not.toHaveBeenCalled();
  });
});
