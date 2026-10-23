// @vitest-environment jsdom
/**
 * Drive uploader setup instructions (components/posts/DriveUploaderInstructions
 * .tsx) — rendered in the Google Drive Auto-Post setup card AND the
 * "How it works" modal on app/posts/create.
 *
 * Owner-mandated copy: the TITLE-to-CAPTION matching rule and the Google
 * "not verified" consent note must both render, verbatim, with no em/en
 * dashes (user-facing copy rule).
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  DriveUploaderInstructions,
  DRIVE_MATCH_RULE_COPY,
  DRIVE_CONSENT_NOTE_COPY,
} from "@/components/posts/DriveUploaderInstructions";

describe("DriveUploaderInstructions", () => {
  it("renders the file-name-to-caption matching rule", () => {
    render(<DriveUploaderInstructions />);
    expect(screen.getByText(DRIVE_MATCH_RULE_COPY)).toBeInTheDocument();
    // Pin the owner-mandated wording.
    expect(DRIVE_MATCH_RULE_COPY).toBe(
      "Name your video file to match the caption of the planned post you want it to fill. Files that do not match a planned post are scheduled as new posts, and the filename (without the extension) becomes the caption.",
    );
    expect(DRIVE_MATCH_RULE_COPY).toMatch(/filename/i);
    expect(DRIVE_MATCH_RULE_COPY).toMatch(/extension/i);
    expect(DRIVE_MATCH_RULE_COPY).toMatch(/planned post/i);
  });

  it("renders the Google consent popup note (Advanced, then Continue)", () => {
    render(<DriveUploaderInstructions />);
    expect(screen.getByText(DRIVE_CONSENT_NOTE_COPY)).toBeInTheDocument();
    expect(DRIVE_CONSENT_NOTE_COPY).toBe(
      "If Google shows a screen saying the app is not verified or approved, click Advanced, then Continue to proceed. This is expected.",
    );
  });

  it("copy contains no em or en dashes (user-facing copy rule)", () => {
    expect(DRIVE_MATCH_RULE_COPY).not.toMatch(/[–—]/);
    expect(DRIVE_CONSENT_NOTE_COPY).not.toMatch(/[–—]/);
  });
});
