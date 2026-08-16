// @vitest-environment jsdom
/**
 * BatchSourceScreen — Drive decoy gone, real Drive rail only.
 *
 * The leftover tab said "Google Drive folder" and offered a rail toggle.
 * That sent people hunting for the watched folder into a one-time scan.
 * These edges pin: no decoy CTA, no rail switch, and the real Accounts door.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { BatchSourceScreen } from "@/components/posts/composer/BatchSourceScreen";

function renderScreen(
  over: Partial<Parameters<typeof BatchSourceScreen>[0]> = {},
) {
  const props = {
    heading: "Upload your clips",
    subtitle: "Each one becomes its own planner row.",
    source: "upload" as const,
    onSource: vi.fn(),
    items: [] as const,
    onAddFiles: vi.fn(),
    onRemove: vi.fn(),
    folderUrl: "",
    onFolderUrl: vi.fn(),
    scanning: false,
    scanError: "",
    onScan: vi.fn(),
    onNext: vi.fn(),
    ...over,
  };
  return { ...render(<BatchSourceScreen {...props} />), props };
}

function decoyControls() {
  return {
    oldTab: screen.queryByRole("tab", { name: /Google Drive folder/i }),
    premium: screen.queryByTestId("batch-premium-toggle"),
    driveRail: screen.queryByTestId("drive-premium-rail-toggle"),
    normalOnBoosted: screen.queryByText(/post normal on boosted/i),
  };
}

describe("BatchSourceScreen — no decoy CTA", () => {
  it("Upload tab never shows a Drive watch button or the old folder words", () => {
    renderScreen();
    expect(screen.queryByTestId("batch-drive-watch-cta")).toBeNull();
    expect(screen.queryByText(/Accounts → Google Drive/i)).toBeNull();
    expect(decoyControls().oldTab).toBeNull();
    expect(document.body.textContent ?? "").not.toMatch(/Google Drive folder/i);
  });

  it("Drive tab without a door does not grow a dead decoy button", () => {
    renderScreen({ source: "drive" });
    expect(screen.queryByTestId("batch-drive-watch-cta")).toBeNull();
    expect(screen.queryByRole("button", { name: /Set up a watched folder/i })).toBeNull();
    expect(screen.getByText(/Accounts → Google Drive/i)).toBeInTheDocument();
    expect(decoyControls().premium).toBeNull();
    expect(decoyControls().driveRail).toBeNull();
    expect(decoyControls().normalOnBoosted).toBeNull();
  });

  it("Drive tab with the real door never also prints the Accounts fallback", async () => {
    const user = userEvent.setup();
    const onOpenDriveAutoPost = vi.fn();
    renderScreen({ source: "drive", onOpenDriveAutoPost });

    expect(screen.queryByText(/Accounts → Google Drive/i)).toBeNull();
    const cta = screen.getByTestId("batch-drive-watch-cta");
    expect(cta).toHaveTextContent(/Set up a watched folder/i);
    await user.click(cta);
    expect(onOpenDriveAutoPost).toHaveBeenCalledTimes(1);
    expect(decoyControls().oldTab).toBeNull();
    expect(decoyControls().premium).toBeNull();
  });

  it("staged Drive clips still do not offer a per-batch rail toggle", () => {
    renderScreen({
      source: "drive",
      folderUrl: "https://drive.google.com/drive/folders/abc",
      items: [
        {
          ref: "batch-1",
          source: "drive",
          filename: "cut.mp4",
          driveFileId: "file-1",
          description: "",
        },
      ],
    });
    expect(screen.getByText("cut.mp4")).toBeInTheDocument();
    expect(decoyControls().premium).toBeNull();
    expect(decoyControls().driveRail).toBeNull();
    expect(decoyControls().normalOnBoosted).toBeNull();
    expect(screen.queryByRole("tab", { name: /Google Drive folder/i })).toBeNull();
  });
});
