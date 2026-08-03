/**
 * The Auto Poster's Drive button label.
 *
 * The whole point of this helper is that ONE fixed label is a lie in one of its
 * two states, so every case here is really the same assertion: the words the
 * button shows match the state the account is actually in.
 */
import { describe, it, expect } from "vitest";
import { deriveDriveEntryPoint } from "@/lib/drive/entry-point";

const LOADED = { loaded: true, failed: false };

describe("deriveDriveEntryPoint", () => {
  it("says 'Set up Drive' when no campaign has a watch folder", () => {
    const view = deriveDriveEntryPoint(
      [{ driveWatchFolder: null }, {}],
      LOADED,
    );
    expect(view.state).toBe("none");
    expect(view.label).toBe("Set up Drive");
    expect(view.detail).toBeNull();
    expect(view.ariaLabel).toBe("Set up Google Drive auto-posting");
  });

  it("says 'Edit Drive' AND names the folder when one is being watched", () => {
    const view = deriveDriveEntryPoint(
      [
        { driveWatchFolder: null },
        { driveWatchFolder: { isActive: true, folderName: "Ripple Uploads" } },
      ],
      LOADED,
    );
    expect(view.state).toBe("watching");
    expect(view.label).toBe("Edit Drive");
    expect(view.detail).toBe("Ripple Uploads");
    expect(view.ariaLabel).toContain("watching Ripple Uploads");
  });

  it("never says 'Set up' once a folder exists — that would read as 'you have nothing'", () => {
    const view = deriveDriveEntryPoint(
      [{ driveWatchFolder: { isActive: true, folderName: "Clips" } }],
      LOADED,
    );
    expect(view.label).not.toMatch(/set up/i);
    expect(view.ariaLabel).not.toMatch(/set up/i);
  });

  it("counts folders instead of naming one when several are active", () => {
    const view = deriveDriveEntryPoint(
      [
        { driveWatchFolder: { isActive: true, folderName: "A" } },
        { driveWatchFolder: { isActive: true, folderName: "B" } },
      ],
      LOADED,
    );
    expect(view.state).toBe("watching");
    expect(view.detail).toBe("2 folders");
    expect(view.folderCount).toBe(2);
  });

  it("distinguishes PAUSED from watching — a configured folder that is not importing", () => {
    const view = deriveDriveEntryPoint(
      [{ driveWatchFolder: { isActive: false, folderName: "Ripple Uploads" } }],
      LOADED,
    );
    expect(view.state).toBe("paused");
    expect(view.label).toBe("Edit Drive");
    expect(view.detail).toBe("Ripple Uploads · paused");
    expect(view.ariaLabel).toContain("paused");
  });

  it("only one active folder among paused ones still reads as watching that one", () => {
    const view = deriveDriveEntryPoint(
      [
        { driveWatchFolder: { isActive: false, folderName: "Old" } },
        { driveWatchFolder: { isActive: true, folderName: "Current" } },
      ],
      LOADED,
    );
    expect(view.state).toBe("watching");
    expect(view.detail).toBe("Current");
  });

  it("falls back to a count when the payload carries no usable folder name", () => {
    expect(
      deriveDriveEntryPoint(
        [{ driveWatchFolder: { isActive: true } }],
        LOADED,
      ).detail,
    ).toBe("1 folder");
    expect(
      deriveDriveEntryPoint(
        [{ driveWatchFolder: { isActive: true, folderName: "   " } }],
        LOADED,
      ).detail,
    ).toBe("1 folder");
  });

  it("claims NOTHING while campaigns are still loading", () => {
    const view = deriveDriveEntryPoint([], { loaded: false, failed: false });
    expect(view.state).toBe("unknown");
    expect(view.label).not.toMatch(/set up/i);
    expect(view.label).not.toMatch(/edit/i);
  });

  it("claims NOTHING when the campaigns fetch FAILED — an empty list is not evidence", () => {
    // The page already shows a retry banner for this case. Saying "Set up
    // Drive" underneath it would contradict it and tell a creator with a live
    // watch folder that they have none.
    const view = deriveDriveEntryPoint([], { loaded: true, failed: true });
    expect(view.state).toBe("unknown");
    expect(view.label).not.toMatch(/set up/i);
  });
});
