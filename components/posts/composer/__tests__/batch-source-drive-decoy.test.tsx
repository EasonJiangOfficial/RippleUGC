// @vitest-environment jsdom
/**
 * BatchSourceScreen Drive tab — one-time scan, not the watched folder.
 *
 * The leftover decoy labelled this tab "Google Drive folder", the same words
 * as Drive auto-post. A creator hunting for a watched folder landed here and
 * got a single public-folder pull. These tests pin the honest copy and the
 * door to Accounts → Google Drive.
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

describe("BatchSourceScreen Drive decoy", () => {
  it("keeps Upload selected by default and does not say Google Drive folder", () => {
    renderScreen();
    expect(screen.getByRole("tab", { name: /Upload files/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: /Scan folder once/i })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    expect(screen.queryByRole("tab", { name: /Google Drive folder/i })).toBeNull();
  });

  it("says the Drive tab is a one-time scan, not a watched folder", async () => {
    const user = userEvent.setup();
    const { props } = renderScreen();
    await user.click(screen.getByRole("tab", { name: /Scan folder once/i }));
    expect(props.onSource).toHaveBeenCalledWith("drive");
  });

  it("on the Drive tab, names the one-time pull and points at Accounts", () => {
    renderScreen({ source: "drive" });
    expect(screen.getByTestId("batch-drive-scan-note")).toHaveTextContent(
      /does not watch the folder/i,
    );
    expect(screen.getByText(/Accounts → Google Drive/i)).toBeInTheDocument();
    expect(screen.queryByTestId("batch-drive-watch-cta")).toBeNull();
  });

  it("the watched-folder CTA fires the real Drive door", async () => {
    const user = userEvent.setup();
    const onOpenDriveAutoPost = vi.fn();
    renderScreen({ source: "drive", onOpenDriveAutoPost });
    expect(screen.queryByText(/Accounts → Google Drive/i)).toBeNull();
    await user.click(screen.getByTestId("batch-drive-watch-cta"));
    expect(onOpenDriveAutoPost).toHaveBeenCalledTimes(1);
  });

  it("disables Scan when the folder link is empty or whitespace", () => {
    const { rerender, props } = renderScreen({ source: "drive", folderUrl: "" });
    expect(screen.getByRole("button", { name: /^Scan$/ })).toBeDisabled();

    rerender(<BatchSourceScreen {...props} folderUrl="   " />);
    expect(screen.getByRole("button", { name: /^Scan$/ })).toBeDisabled();
  });

  it("enables Scan when the folder link has a value", () => {
    renderScreen({
      source: "drive",
      folderUrl: "https://drive.google.com/drive/folders/abc",
    });
    expect(screen.getByRole("button", { name: /^Scan$/ })).toBeEnabled();
  });

  it("shows a scan error and does not offer a rail toggle", () => {
    renderScreen({
      source: "drive",
      folderUrl: "https://drive.google.com/drive/folders/abc",
      scanError: "No videos in that folder.",
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "No videos in that folder.",
    );
    expect(screen.queryByTestId("batch-premium-toggle")).toBeNull();
    expect(screen.queryByTestId("drive-premium-rail-toggle")).toBeNull();
  });

  it("does not call Scan while the button is disabled", async () => {
    const user = userEvent.setup();
    const onScan = vi.fn();
    renderScreen({ source: "drive", folderUrl: "", onScan });
    await user.click(screen.getByRole("button", { name: /^Scan$/ }));
    expect(onScan).not.toHaveBeenCalled();
  });
});
